import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import {
  INFORME_PDF_GENERATOR_PORT,
  type InformePdfGeneratorPort,
} from '../../informes/application/ports/informe-pdf-generator.port.js';
import {
  COMPARADOR_CUADERNILLO,
  CUADERNILLO_INFORME_STORAGE,
  CUADERNILLO_PIPELINE_REPOSITORY,
  TRANSCRIPTOR_CUADERNILLO,
  type AlmacenInformeCuadernillo,
  type ComparadorCuadernillo,
  type CuadernilloPipelineRepository,
  type TranscriptorCuadernillo,
} from './ports/cuadernillo-pipeline.port.js';
import {
  CUADERNILLOS_REPOSITORY_PORT,
  type CuadernillosRepositoryPort,
  type TrabajoCuadernilloReclamado,
} from './ports/cuadernillos-repository.port.js';
import {
  observacionesLecturaDudosa,
  validarComparacion,
  validarPagina,
} from './validar-pipeline.js';

type ResultadoEtapa = 'CONSOLIDADO' | 'DESCARTADO' | 'REQUIERE_REVISION';

@Injectable()
export class CuadernilloPipelineService {
  constructor(
    @Inject(CUADERNILLOS_REPOSITORY_PORT)
    private readonly trabajos: CuadernillosRepositoryPort,
    @Inject(CUADERNILLO_PIPELINE_REPOSITORY)
    private readonly repository: CuadernilloPipelineRepository,
    @Inject(OBJECT_STORAGE_PORT) private readonly objetos: ObjectStoragePort,
    @Inject(TRANSCRIPTOR_CUADERNILLO)
    private readonly transcriptor: TranscriptorCuadernillo,
    @Inject(COMPARADOR_CUADERNILLO)
    private readonly comparador: ComparadorCuadernillo,
    @Inject(INFORME_PDF_GENERATOR_PORT)
    private readonly pdf: InformePdfGeneratorPort | null,
    @Inject(CUADERNILLO_INFORME_STORAGE)
    private readonly almacenInformes: AlmacenInformeCuadernillo | null,
  ) {}

  get habilitado(): boolean {
    return this.pdf !== null && this.almacenInformes !== null;
  }

  async procesar(
    lease: TrabajoCuadernilloReclamado,
    perdioLease: () => boolean,
  ): Promise<ResultadoEtapa> {
    switch (lease.etapa) {
      case 'TRANSCRIBIENDO':
        return this.transcribir(lease, perdioLease);
      case 'COMPARANDO': {
        const { referenciaId, informe } = this.repository.obtenerEntrada(
          lease.cuadernilloId,
        );
        const {
          transcripcion,
          referencia,
          examen: { puntajeMaximo },
        } = informe;
        const resultado = validarComparacion(
          await this.comparador.comparar({
            referencia,
            transcripcion,
            puntajeMaximo,
          }),
          transcripcion,
          puntajeMaximo,
        );
        return !perdioLease() &&
          this.repository.consolidarComparacion(
            lease,
            referenciaId,
            resultado,
            resultado.observaciones.some(
              (o) => o.categoria === 'DUDA_DE_LECTURA',
            ),
            new Date().toISOString(),
          )
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
      case 'GENERANDO_PDF': {
        const { informe } = this.repository.obtenerEntrada(lease.cuadernilloId);
        const resultado = await this.pdf!.generar(informe);
        if (perdioLease()) return 'DESCARTADO';
        const objetoId = await this.almacenInformes!.guardarInformeTemporal(
          lease.cuadernilloId,
          resultado,
        );
        return !perdioLease() &&
          this.repository.consolidarInforme(
            lease,
            objetoId,
            informe.incidencia.length > 0,
            new Date().toISOString(),
          )
          ? 'CONSOLIDADO'
          : 'DESCARTADO';
      }
    }
  }

  private async transcribir(
    lease: TrabajoCuadernilloReclamado,
    perdioLease: () => boolean,
  ): Promise<ResultadoEtapa> {
    const pendientes = new Set(
      this.repository.paginasPendientes(lease.cuadernilloId),
    );
    for (const pagina of lease.paginas) {
      if (!pendientes.has(pagina.numero)) continue;
      if (perdioLease()) return 'DESCARTADO';
      const bytes = await this.objetos.getObjectBytes(
        pagina.claveAlmacenamiento,
      );
      if (perdioLease()) return 'DESCARTADO';
      const lectura = validarPagina(
        await this.transcriptor.transcribir({
          bytes,
          mimeType: pagina.mimeType,
        }),
      );
      if (
        perdioLease() ||
        !this.repository.guardarCheckpoint(
          lease,
          pagina.numero,
          lectura,
          new Date().toISOString(),
        )
      ) {
        return 'DESCARTADO';
      }
    }

    if (perdioLease()) return 'DESCARTADO';
    const transcripcion = this.repository.obtenerTranscripcion(
      lease.cuadernilloId,
    );
    const ahoraIso = new Date().toISOString();
    if (!transcripcion.some((paso) => paso.lectura === 'LEGIBLE')) {
      return this.trabajos.marcarTrabajoCuadernilloRequiereRevision({
        ...lease,
        ahoraIso,
        codigo: 'LECTURA_DUDOSA',
        mensaje:
          'El cuadernillo no contiene pasos que se puedan leer con certeza.',
        reintentable: false,
        transcripcion,
        observaciones: observacionesLecturaDudosa(transcripcion),
      })
        ? 'REQUIERE_REVISION'
        : 'DESCARTADO';
    }
    return this.trabajos.consolidarTranscripcionCuadernillo({
      ...lease,
      transcripcion,
      ahoraIso,
      continuarPipeline: true,
    })
      ? 'CONSOLIDADO'
      : 'DESCARTADO';
  }
}
