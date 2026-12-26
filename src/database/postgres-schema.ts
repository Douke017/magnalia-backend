// Consolidated 25-table 3NF PostgreSQL 16 schema for Magnalia (zero JSON/JSONB/BYTEA, exact NUMERIC(6,2)).
export const POSTGRES_SCHEMA = `
DO $$
BEGIN
  IF current_schema() = 'public' AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    EXECUTE 'CREATE EXTENSION IF NOT EXISTS vector';
  ELSIF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'vector' AND n.nspname = current_schema()
  ) THEN
    EXECUTE 'CREATE DOMAIN vector AS real[]';
  END IF;
END $$;

CREATE TABLE persona (
  id UUID PRIMARY KEY NOT NULL,
  correo_universitario TEXT NOT NULL UNIQUE CHECK (length(trim(correo_universitario)) > 0),
  nombre_completo TEXT NOT NULL CHECK (length(trim(nombre_completo)) > 0),
  perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
  google_sub TEXT NULL UNIQUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sesion (
  id UUID PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(trim(token_hash)) > 0),
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE CASCADE,
  creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expira_en TIMESTAMPTZ NOT NULL,
  revocada_en TIMESTAMPTZ NULL
);

CREATE TABLE materia (
  id UUID PRIMARY KEY NOT NULL,
  codigo TEXT NOT NULL UNIQUE CHECK (length(trim(codigo)) > 0),
  codigo_norm TEXT NOT NULL UNIQUE CHECK (length(trim(codigo_norm)) > 0),
  nombre TEXT NOT NULL CHECK (length(trim(nombre)) > 0)
);

CREATE TABLE semestre (
  id UUID PRIMARY KEY NOT NULL,
  periodo TEXT NOT NULL UNIQUE CHECK (length(trim(periodo)) > 0),
  vigente BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE objeto_privado (
  id UUID PRIMARY KEY NOT NULL,
  proposito TEXT NOT NULL CHECK (proposito IN (
    'ENUNCIADO_PDF',
    'SOLUCION_EJERCICIO',
    'TRANSCRIPCION_PAGINA',
    'INSTRUCCIONES_GENERACION',
    'MATERIAL_RAG',
    'RUBRICA_DOC',
    'BORRADOR_GENERACION',
    'PAQUETE_VERIFICADOR',
    'PAGINA_ANONIMIZADA',
    'INFORME_PDF'
  )),
  clave_almacenamiento TEXT NOT NULL UNIQUE CHECK (length(trim(clave_almacenamiento)) > 0),
  mime_type TEXT NOT NULL CHECK (length(trim(mime_type)) > 0),
  tamano_bytes BIGINT NOT NULL CHECK (tamano_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE', 'CONFIRMADO', 'ELIMINADO')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmado_en TIMESTAMPTZ NULL,
  eliminado_en TIMESTAMPTZ NULL,
  reconciliacion_en TIMESTAMPTZ NULL,
  reserva_expira_en TIMESTAMPTZ NULL,
  CHECK (
    (proposito = 'ENUNCIADO_PDF' AND mime_type IN ('application/pdf', 'image/png', 'image/jpeg')) OR
    (proposito = 'INFORME_PDF' AND mime_type = 'application/pdf') OR
    (proposito = 'PAGINA_ANONIMIZADA' AND mime_type IN ('image/png', 'image/jpeg', 'image/webp')) OR
    (proposito = 'MATERIAL_RAG' AND mime_type IN ('application/pdf', 'text/markdown')) OR
    (proposito IN ('RUBRICA_DOC', 'TRANSCRIPCION_PAGINA', 'BORRADOR_GENERACION') AND mime_type IN ('application/yaml', 'text/yaml')) OR
    (proposito IN ('SOLUCION_EJERCICIO', 'INSTRUCCIONES_GENERACION') AND mime_type = 'text/markdown') OR
    (proposito = 'PAQUETE_VERIFICADOR' AND mime_type IN ('application/gzip', 'application/x-tar'))
  )
);

CREATE TABLE docente_materia (
  id UUID PRIMARY KEY NOT NULL,
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
  materia_id UUID NOT NULL REFERENCES materia(id) ON DELETE RESTRICT,
  rubrica_objeto_id UUID NULL REFERENCES objeto_privado(id) ON DELETE SET NULL,
  rubrica_hash TEXT NULL CHECK (rubrica_hash IS NULL OR length(rubrica_hash) = 64),
  rubrica_confirmada_en TIMESTAMPTZ NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (docente_id, materia_id),
  CHECK ((rubrica_confirmada_en IS NOT NULL) <= (rubrica_objeto_id IS NOT NULL))
);

CREATE TABLE paralelo (
  id UUID PRIMARY KEY NOT NULL,
  docente_materia_id UUID NOT NULL REFERENCES docente_materia(id) ON DELETE RESTRICT,
  semestre_id UUID NOT NULL REFERENCES semestre(id) ON DELETE RESTRICT,
  designacion TEXT NOT NULL CHECK (length(trim(designacion)) > 0),
  designacion_norm TEXT NOT NULL CHECK (length(trim(designacion_norm)) > 0),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (docente_materia_id, semestre_id, designacion_norm)
);

CREATE TABLE elemento_competencia (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  nombre TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
  nombre_norm TEXT NOT NULL CHECK (length(trim(nombre_norm)) > 0),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (paralelo_id, nombre_norm)
);

CREATE TABLE inscripcion (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  persona_id UUID NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (paralelo_id, persona_id)
);

CREATE TABLE criterio_rubrica (
  id UUID PRIMARY KEY NOT NULL,
  docente_materia_id UUID NOT NULL REFERENCES docente_materia(id) ON DELETE CASCADE,
  grupo_codigo TEXT NOT NULL DEFAULT 'GENERAL' CHECK (length(trim(grupo_codigo)) > 0),
  orden INTEGER NOT NULL CHECK (orden >= 1),
  nombre TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
  descripcion TEXT NOT NULL CHECK (length(trim(descripcion)) > 0),
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (docente_materia_id, grupo_codigo, orden)
);

CREATE TABLE material_rag (
  id UUID PRIMARY KEY NOT NULL,
  docente_materia_id UUID NOT NULL REFERENCES docente_materia(id) ON DELETE CASCADE,
  objeto_id UUID NOT NULL UNIQUE REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  clase TEXT NOT NULL CHECK (clase IN ('PLAN_GLOBAL', 'PRACTICA', 'SOLUCIONARIO', 'EXAMEN_ANTERIOR', 'APUNTE')),
  titulo TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
  habilitado BOOLEAN NOT NULL DEFAULT TRUE,
  estado_indexacion TEXT NOT NULL CHECK (estado_indexacion IN ('EN_COLA', 'INDEXANDO', 'LISTO', 'FALLIDO')),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fragmento_rag (
  id UUID PRIMARY KEY NOT NULL,
  material_id UUID NOT NULL REFERENCES material_rag(id) ON DELETE CASCADE,
  pagina INTEGER NOT NULL CHECK (pagina >= 1),
  orden INTEGER NOT NULL CHECK (orden >= 1),
  tema TEXT NOT NULL,
  contenido TEXT NOT NULL,
  modelo_embedding TEXT NOT NULL,
  embedding vector NOT NULL,
  UNIQUE (material_id, pagina, orden)
);

CREATE TABLE examen (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  tipo TEXT NOT NULL DEFAULT 'REGULAR' CHECK (tipo IN ('REGULAR', 'RECUPERATORIO')),
  titulo TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
  objeto_enunciado_id UUID NOT NULL UNIQUE REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  puntaje_total NUMERIC(6,2) NULL CHECK (puntaje_total IS NULL OR (puntaje_total > 0 AND puntaje_total <= 1000)),
  estado_referencia TEXT NOT NULL CHECK (estado_referencia IN ('EN_COLA', 'PROCESANDO', 'POR_CONFIRMAR', 'CONFIRMADA', 'FALLIDA')),
  referencia_version UUID NULL,
  modelo_referencia TEXT NULL,
  estado_ciclo TEXT NOT NULL DEFAULT 'ABIERTO' CHECK (estado_ciclo IN ('ABIERTO', 'REABIERTO', 'CERRADO')),
  cerrado_por UUID NULL REFERENCES persona(id) ON DELETE RESTRICT,
  cerrado_en TIMESTAMPTZ NULL,
  incidencia_codigo TEXT NULL CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN ('DEPENDENCIA_TEMPORAL', 'LECTURA_DUDOSA', 'REFERENCIA_INCOMPLETA', 'RESULTADO_INVALIDO', 'COMPILACION_FALLIDA')),
  incidencia_mensaje TEXT NULL CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
  incidencia_reintentable BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    CASE
      WHEN estado_ciclo = 'CERRADO' THEN num_nonnulls(cerrado_por, cerrado_en) = 2
      ELSE num_nonnulls(cerrado_por, cerrado_en) = 0
    END
  )
);

CREATE TABLE examen_elemento (
  examen_id UUID NOT NULL REFERENCES examen(id) ON DELETE CASCADE,
  elemento_id UUID NOT NULL REFERENCES elemento_competencia(id) ON DELETE RESTRICT,
  PRIMARY KEY (examen_id, elemento_id)
);

CREATE TABLE ejercicio (
  id UUID PRIMARY KEY NOT NULL,
  examen_id UUID NOT NULL REFERENCES examen(id) ON DELETE CASCADE,
  elemento_id UUID NOT NULL REFERENCES elemento_competencia(id) ON DELETE RESTRICT,
  grupo_rubrica_codigo TEXT NOT NULL DEFAULT 'GENERAL' CHECK (length(trim(grupo_rubrica_codigo)) > 0),
  orden INTEGER NOT NULL CHECK (orden >= 1),
  clave_ejercicio TEXT NOT NULL CHECK (length(trim(clave_ejercicio)) > 0),
  etiqueta_ejercicio TEXT NOT NULL CHECK (length(trim(etiqueta_ejercicio)) > 0),
  enunciado_latex TEXT NOT NULL,
  solucion_objeto_id UUID NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  resultado_esperado_latex TEXT NULL,
  puntaje_maximo NUMERIC(6,2) NULL CHECK (puntaje_maximo IS NULL OR (puntaje_maximo > 0 AND puntaje_maximo <= 1000)),
  confirmado_en TIMESTAMPTZ NULL,
  UNIQUE (examen_id, orden),
  UNIQUE (examen_id, clave_ejercicio)
);

CREATE TABLE generacion_ia (
  id UUID PRIMARY KEY NOT NULL,
  docente_materia_id UUID NOT NULL REFERENCES docente_materia(id) ON DELETE CASCADE,
  paralelo_id UUID NULL REFERENCES paralelo(id) ON DELETE SET NULL,
  examen_id UUID NULL UNIQUE REFERENCES examen(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('EXAMEN_REGULAR', 'EXAMEN_RECUPERATORIO', 'RUBRICA')),
  cantidad_ejercicios INTEGER NULL CHECK (cantidad_ejercicios IS NULL OR cantidad_ejercicios > 0),
  tipo_ejercicio TEXT NULL,
  dificultad TEXT NULL,
  instrucciones_objeto_id UUID NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  borrador_objeto_id UUID NULL REFERENCES objeto_privado(id) ON DELETE SET NULL,
  estado TEXT NOT NULL CHECK (estado IN ('EN_COLA', 'GENERANDO', 'LISTA', 'DESCARTADA', 'FALLIDA')),
  creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fuente_generacion (
  generacion_id UUID NOT NULL REFERENCES generacion_ia(id) ON DELETE CASCADE,
  fragmento_id UUID NOT NULL REFERENCES fragmento_rag(id) ON DELETE CASCADE,
  posicion INTEGER NOT NULL CHECK (posicion >= 1),
  similitud REAL NOT NULL,
  PRIMARY KEY (generacion_id, fragmento_id),
  UNIQUE (generacion_id, posicion)
);

CREATE TABLE verificador_catalogo (
  codigo TEXT PRIMARY KEY NOT NULL CHECK (length(trim(codigo)) > 0),
  dominio TEXT NOT NULL CHECK (length(trim(dominio)) > 0),
  version_hash TEXT NOT NULL CHECK (length(version_hash) = 64),
  objeto_paquete_id UUID NOT NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cuadernillo (
  id UUID PRIMARY KEY NOT NULL,
  examen_id UUID NOT NULL REFERENCES examen(id) ON DELETE RESTRICT,
  inscripcion_id UUID NOT NULL REFERENCES inscripcion(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  huella_paginas TEXT NOT NULL CHECK (length(huella_paginas) = 64),
  hojas_completas BOOLEAN NOT NULL DEFAULT FALSE,
  estado_proceso TEXT NOT NULL CHECK (estado_proceso IN (
    'EN_COLA',
    'TRANSCRIBIENDO',
    'ESPERA_REFERENCIA',
    'VERIFICANDO',
    'POR_CONFIRMAR',
    'CONFIRMADO',
    'FALLIDO'
  )),
  referencia_version_comparada UUID NULL,
  modelo_comparacion TEXT NULL,
  puntaje_propuesto NUMERIC(6,2) NULL CHECK (puntaje_propuesto IS NULL OR (puntaje_propuesto >= 0 AND puntaje_propuesto <= 1000)),
  puntaje_confirmado NUMERIC(6,2) NULL CHECK (puntaje_confirmado IS NULL OR (puntaje_confirmado >= 0 AND puntaje_confirmado <= 1000)),
  confirmado_por UUID NULL REFERENCES persona(id) ON DELETE RESTRICT,
  confirmado_en TIMESTAMPTZ NULL,
  informe_objeto_id UUID NULL UNIQUE REFERENCES objeto_privado(id) ON DELETE SET NULL,
  estado_informe TEXT NOT NULL DEFAULT 'SIN_GENERAR' CHECK (estado_informe IN ('SIN_GENERAR', 'PENDIENTE', 'LISTO', 'FALLIDO')),
  incidencia_codigo TEXT NULL CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN (
    'DEPENDENCIA_TEMPORAL',
    'LECTURA_DUDOSA',
    'REFERENCIA_INCOMPLETA',
    'RESULTADO_INVALIDO',
    'COMPILACION_FALLIDA'
  )),
  incidencia_mensaje TEXT NULL CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
  incidencia_reintentable BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (examen_id, inscripcion_id),
  CHECK (
    CASE
      WHEN estado_proceso = 'CONFIRMADO' THEN num_nonnulls(confirmado_en, confirmado_por, puntaje_confirmado) = 3
      ELSE num_nonnulls(confirmado_en, confirmado_por, puntaje_confirmado) = 0
    END
  ),
  CHECK (estado_informe <> 'LISTO' OR informe_objeto_id IS NOT NULL)
);

CREATE TABLE cuadernillo_pagina (
  id UUID PRIMARY KEY NOT NULL,
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  numero INTEGER NOT NULL CHECK (numero BETWEEN 1 AND 20),
  objeto_imagen_id UUID NOT NULL UNIQUE REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  transcripcion_modelo TEXT NULL,
  transcripcion_objeto_id UUID NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  transcrita_en TIMESTAMPTZ NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cuadernillo_id, numero)
);

CREATE TABLE paso_desarrollo (
  id UUID PRIMARY KEY NOT NULL,
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  ejercicio_id UUID NULL REFERENCES ejercicio(id) ON DELETE CASCADE,
  etiqueta_ejercicio TEXT NOT NULL CHECK (length(trim(etiqueta_ejercicio)) > 0),
  pagina_numero INTEGER NOT NULL CHECK (pagina_numero >= 1),
  orden INTEGER NOT NULL CHECK (orden >= 1),
  region_x INTEGER NULL,
  region_y INTEGER NULL,
  region_ancho INTEGER NULL,
  region_alto INTEGER NULL,
  CHECK (
    num_nonnulls(region_x, region_y, region_ancho, region_alto) = 0 OR
    (
      num_nonnulls(region_x, region_y, region_ancho, region_alto) = 4 AND
      region_x >= 0 AND region_y >= 0 AND region_ancho > 0 AND region_alto > 0
    )
  ),
  latex_leido TEXT NULL,
  latex_corregido_docente TEXT NULL,
  marca_cierre TEXT NULL CHECK (marca_cierre IS NULL OR marca_cierre IN ('RESPUESTA', 'FINAL')),
  estado_paso TEXT NOT NULL CHECK (estado_paso IN (
    'VALIDO',
    'ERROR_INICIAL',
    'ERROR_ARRASTRE',
    'RECTIFICADO',
    'METODO_NO_ADMITIDO',
    'DUDA_LECTURA',
    'NO_VERIFICABLE'
  )),
  paso_origen_error_id UUID NULL REFERENCES paso_desarrollo(id) ON DELETE SET NULL,
  verificador_codigo TEXT NULL REFERENCES verificador_catalogo(codigo) ON DELETE SET NULL,
  verificador_hash TEXT NULL,
  tipo_error_codigo TEXT NULL,
  detalle_verificacion TEXT NULL,
  UNIQUE (cuadernillo_id, pagina_numero, orden)
);

CREATE TABLE valoracion_ejercicio (
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  ejercicio_id UUID NOT NULL REFERENCES ejercicio(id) ON DELETE CASCADE,
  estado_evaluacion TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (estado_evaluacion IN ('CORRECTO', 'INCORRECTO', 'INCONCLUSO', 'PENDIENTE')),
  resultado_leido_latex TEXT NULL,
  evidencia_pagina INTEGER NULL CHECK (evidencia_pagina IS NULL OR evidencia_pagina >= 1),
  evidencia_paso INTEGER NULL CHECK (evidencia_paso IS NULL OR evidencia_paso >= 1),
  evidencia_ejercicio TEXT NULL,
  puntaje_propuesto NUMERIC(6,2) NULL CHECK (puntaje_propuesto IS NULL OR (puntaje_propuesto >= 0 AND puntaje_propuesto <= 1000)),
  fundamento TEXT NOT NULL CHECK (length(trim(fundamento)) > 0),
  accion_docente TEXT NULL CHECK (accion_docente IN ('ACEPTADA', 'AJUSTADA', 'RESUELTA_MANUAL')),
  puntaje_final NUMERIC(6,2) NULL CHECK (puntaje_final IS NULL OR (puntaje_final >= 0 AND puntaje_final <= 1000)),
  motivo_docente TEXT NULL,
  decidido_en TIMESTAMPTZ NULL,
  PRIMARY KEY (cuadernillo_id, ejercicio_id),
  CHECK (num_nonnulls(accion_docente, puntaje_final, decidido_en) IN (0, 3)),
  CHECK (
    accion_docente IS NULL OR
    (accion_docente = 'ACEPTADA' AND puntaje_propuesto IS NOT NULL AND puntaje_final = puntaje_propuesto) OR
    (accion_docente = 'AJUSTADA' AND puntaje_propuesto IS NOT NULL AND puntaje_final <> puntaje_propuesto) OR
    (accion_docente = 'RESUELTA_MANUAL' AND puntaje_propuesto IS NULL)
  )
);

CREATE TABLE envio_informe (
  id UUID PRIMARY KEY NOT NULL,
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  informe_objeto_id UUID NOT NULL REFERENCES objeto_privado(id) ON DELETE RESTRICT,
  estado TEXT NOT NULL CHECK (estado IN ('EN_COLA', 'ACEPTADO_PROVEEDOR', 'ENTREGADO', 'FALLIDO', 'INCIERTO')),
  mensaje_proveedor_id TEXT NULL UNIQUE,
  detalle_error TEXT NULL,
  solicitado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE trabajo_cola (
  id UUID PRIMARY KEY NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN (
    'INDEXAR_MATERIAL',
    'GENERAR_BORRADOR_IA',
    'RESOLVER_REFERENCIA',
    'PROCESAR_CUADERNILLO',
    'RECALIFICAR_EXAMEN',
    'GENERAR_INFORME_PDF',
    'ENVIAR_INFORME_CORREO'
  )),
  referencia_entidad_id UUID NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('EN_COLA', 'PROCESANDO', 'COMPLETADO', 'FALLIDO', 'REQUIERE_REVISION')),
  etapa_cuadernillo TEXT NULL CHECK (etapa_cuadernillo IS NULL OR etapa_cuadernillo IN ('TRANSCRIBIENDO', 'COMPARANDO', 'GENERANDO_PDF')),
  intentos INTEGER NOT NULL DEFAULT 0 CHECK (intentos >= 0),
  max_intentos INTEGER NOT NULL DEFAULT 3 CHECK (max_intentos >= 1),
  lease_token TEXT NULL,
  lease_expira_en TIMESTAMPTZ NULL,
  disponible_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ultimo_error_codigo TEXT NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE clave_idempotencia (
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE CASCADE,
  tipo_operacion TEXT NOT NULL CHECK (length(trim(tipo_operacion)) > 0),
  clave UUID NOT NULL,
  huella_solicitud TEXT NOT NULL CHECK (length(huella_solicitud) = 64),
  recurso_id UUID NULL,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expira_en TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
  PRIMARY KEY (docente_id, tipo_operacion, clave)
);

DO $$
BEGIN
  IF current_schema() = 'public' AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'ALTER TABLE fragmento_rag ALTER COLUMN embedding TYPE vector(768) USING embedding::vector(768)';
    EXECUTE 'CREATE INDEX idx_fragmento_rag_hnsw ON fragmento_rag USING hnsw (embedding vector_cosine_ops)';
  END IF;
END $$;

CREATE UNIQUE INDEX persona_correo_normalizado ON persona (lower(correo_universitario));
CREATE INDEX idx_sesion_docente_id ON sesion (docente_id);
CREATE INDEX idx_sesion_expira_en ON sesion (expira_en);
CREATE INDEX idx_sesion_activa ON sesion (docente_id, expira_en) WHERE revocada_en IS NULL;
CREATE UNIQUE INDEX idx_semestre_unico_vigente ON semestre (vigente) WHERE vigente = TRUE;
CREATE INDEX idx_docente_materia_materia ON docente_materia (materia_id);
CREATE INDEX idx_docente_materia_rubrica_obj ON docente_materia (rubrica_objeto_id);
CREATE INDEX idx_paralelo_semestre ON paralelo (semestre_id);
CREATE INDEX idx_inscripcion_persona_id ON inscripcion (persona_id);
CREATE INDEX idx_material_rag_ambito ON material_rag (docente_materia_id);
CREATE INDEX idx_examen_paralelo_actualizado ON examen (paralelo_id, actualizado_en DESC);
CREATE INDEX idx_examen_cerrado_por ON examen (cerrado_por);
CREATE INDEX idx_examen_elemento_elemento ON examen_elemento (elemento_id);
CREATE INDEX idx_ejercicio_elemento ON ejercicio (elemento_id);
CREATE INDEX idx_ejercicio_solucion_objeto_id ON ejercicio (solucion_objeto_id);
CREATE INDEX idx_generacion_ambito ON generacion_ia (docente_materia_id, creada_en DESC);
CREATE INDEX idx_generacion_paralelo ON generacion_ia (paralelo_id);
CREATE INDEX idx_generacion_borrador_obj ON generacion_ia (borrador_objeto_id);
CREATE INDEX idx_generacion_ia_instrucciones_objeto_id ON generacion_ia (instrucciones_objeto_id);
CREATE INDEX idx_fuente_generacion_fragmento ON fuente_generacion (fragmento_id);
CREATE INDEX idx_verificador_catalogo_obj ON verificador_catalogo (objeto_paquete_id);
CREATE INDEX idx_cuadernillo_inscripcion ON cuadernillo (inscripcion_id);
CREATE INDEX idx_cuadernillo_examen_estado ON cuadernillo (examen_id, estado_proceso, actualizado_en DESC);
CREATE INDEX idx_cuadernillo_confirmado_por ON cuadernillo (confirmado_por);
CREATE INDEX idx_cuadernillo_pagina_transcripcion_objeto_id ON cuadernillo_pagina (transcripcion_objeto_id);
CREATE INDEX idx_paso_ejercicio ON paso_desarrollo (ejercicio_id);
CREATE INDEX idx_paso_origen_error ON paso_desarrollo (paso_origen_error_id);
CREATE INDEX idx_paso_verificador ON paso_desarrollo (verificador_codigo, verificador_hash);
CREATE INDEX idx_paso_tipo_error ON paso_desarrollo (ejercicio_id, tipo_error_codigo) WHERE tipo_error_codigo IS NOT NULL;
CREATE INDEX idx_valoracion_ejercicio ON valoracion_ejercicio (ejercicio_id);
CREATE INDEX idx_envio_informe_cuadernillo ON envio_informe (cuadernillo_id, solicitado_en DESC);
CREATE INDEX idx_envio_informe_objeto ON envio_informe (informe_objeto_id);
CREATE INDEX idx_objeto_privado_pendiente ON objeto_privado (estado, creado_en) WHERE estado = 'PENDIENTE';
CREATE INDEX idx_objeto_privado_reconciliacion ON objeto_privado (estado, reconciliacion_en, creado_en) WHERE estado = 'PENDIENTE';
CREATE INDEX idx_objeto_privado_reserva_pendiente ON objeto_privado (estado, reserva_expira_en) WHERE estado = 'PENDIENTE' AND reserva_expira_en IS NOT NULL;
CREATE UNIQUE INDEX idx_trabajo_cola_entidad_unica ON trabajo_cola (tipo, referencia_entidad_id) WHERE tipo IN ('RESOLVER_REFERENCIA', 'PROCESAR_CUADERNILLO');
CREATE INDEX idx_trabajo_cola_reclamable ON trabajo_cola (tipo, estado, disponible_en, lease_expira_en);
CREATE INDEX idx_trabajo_cola_activa ON trabajo_cola (tipo, creado_en, disponible_en) WHERE estado IN ('EN_COLA', 'PROCESANDO');
CREATE INDEX idx_clave_idempotencia_expira ON clave_idempotencia (expira_en);
CREATE INDEX idx_clave_idempotencia_recurso ON clave_idempotencia (recurso_id) WHERE recurso_id IS NOT NULL;

CREATE FUNCTION comprobar_proposito_objeto() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_obj_id UUID;
  v_proposito_esperado TEXT := TG_ARGV[1];
  v_ok BOOLEAN;
BEGIN
  EXECUTE format('SELECT ($1).%I', TG_ARGV[0]) INTO v_obj_id USING NEW;
  IF v_obj_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM objeto_privado
    WHERE id = v_obj_id
      AND proposito = v_proposito_esperado
      AND estado = 'CONFIRMADO'
  ) INTO v_ok;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'El objeto % no está CONFIRMADO o no corresponde al propósito %', v_obj_id, v_proposito_esperado
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_obj_docente_materia_rubrica BEFORE INSERT OR UPDATE OF rubrica_objeto_id ON docente_materia
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('rubrica_objeto_id', 'RUBRICA_DOC');
CREATE TRIGGER trg_obj_material_rag BEFORE INSERT OR UPDATE OF objeto_id ON material_rag
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('objeto_id', 'MATERIAL_RAG');
CREATE TRIGGER trg_obj_examen_enunciado BEFORE INSERT OR UPDATE OF objeto_enunciado_id ON examen
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('objeto_enunciado_id', 'ENUNCIADO_PDF');
CREATE TRIGGER trg_obj_ejercicio_solucion BEFORE INSERT OR UPDATE OF solucion_objeto_id ON ejercicio
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('solucion_objeto_id', 'SOLUCION_EJERCICIO');
CREATE TRIGGER trg_obj_generacion_instrucciones BEFORE INSERT OR UPDATE OF instrucciones_objeto_id ON generacion_ia
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('instrucciones_objeto_id', 'INSTRUCCIONES_GENERACION');
CREATE TRIGGER trg_obj_generacion_borrador BEFORE INSERT OR UPDATE OF borrador_objeto_id ON generacion_ia
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('borrador_objeto_id', 'BORRADOR_GENERACION');
CREATE TRIGGER trg_obj_verificador_paquete BEFORE INSERT OR UPDATE OF objeto_paquete_id ON verificador_catalogo
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('objeto_paquete_id', 'PAQUETE_VERIFICADOR');
CREATE TRIGGER trg_obj_cuadernillo_informe BEFORE INSERT OR UPDATE OF informe_objeto_id ON cuadernillo
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('informe_objeto_id', 'INFORME_PDF');
CREATE TRIGGER trg_obj_pagina_imagen BEFORE INSERT OR UPDATE OF objeto_imagen_id ON cuadernillo_pagina
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('objeto_imagen_id', 'PAGINA_ANONIMIZADA');
CREATE TRIGGER trg_obj_pagina_transcripcion BEFORE INSERT OR UPDATE OF transcripcion_objeto_id ON cuadernillo_pagina
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('transcripcion_objeto_id', 'TRANSCRIPCION_PAGINA');
CREATE TRIGGER trg_obj_envio_informe BEFORE INSERT OR UPDATE OF informe_objeto_id ON envio_informe
  FOR EACH ROW EXECUTE FUNCTION comprobar_proposito_objeto('informe_objeto_id', 'INFORME_PDF');

CREATE FUNCTION comprobar_ciclo_examen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_semestre_vigente BOOLEAN;
  v_pendientes INTEGER;
BEGIN
  IF TG_OP = 'INSERT' AND NEW.estado_ciclo = 'REABIERTO' THEN
    RAISE EXCEPTION 'Un examen nuevo no puede crearse directamente en estado REABIERTO'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.estado_ciclo IN ('CERRADO', 'REABIERTO') AND NEW.estado_ciclo = 'ABIERTO' THEN
      RAISE EXCEPTION 'Un examen cerrado solo puede pasar a REABIERTO para recalificación general, nunca volver a ABIERTO'
        USING ERRCODE = '23514';
    END IF;
    IF OLD.estado_ciclo = 'ABIERTO' AND NEW.estado_ciclo = 'REABIERTO' THEN
      RAISE EXCEPTION 'Solo un examen previamente CERRADO puede pasar a REABIERTO'
        USING ERRCODE = '23514';
    END IF;
    IF OLD.estado_ciclo = 'CERRADO' AND NEW.estado_ciclo = 'REABIERTO' THEN
      SELECT s.vigente INTO v_semestre_vigente
      FROM paralelo p JOIN semestre s ON s.id = p.semestre_id
      WHERE p.id = NEW.paralelo_id;
      IF v_semestre_vigente IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'Solo se puede reabrir un examen perteneciente al semestre vigente'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  IF NEW.estado_ciclo = 'CERRADO' AND (TG_OP = 'INSERT' OR OLD.estado_ciclo <> 'CERRADO') THEN
    SELECT count(*) INTO v_pendientes
    FROM cuadernillo
    WHERE examen_id = NEW.id AND estado_proceso <> 'CONFIRMADO';
    IF v_pendientes > 0 THEN
      RAISE EXCEPTION 'No se puede cerrar el examen mientras existan cuadernillos sin confirmar'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER validar_ciclo_examen BEFORE INSERT OR UPDATE ON examen
  FOR EACH ROW EXECUTE FUNCTION comprobar_ciclo_examen();

CREATE FUNCTION comprobar_examen_elemento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM ejercicio WHERE examen_id = OLD.examen_id AND elemento_id = OLD.elemento_id) THEN
      RAISE EXCEPTION 'No se puede retirar del examen un elemento que tiene ejercicios asociados'
        USING ERRCODE = '23503';
    END IF;
    RETURN OLD;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM examen x
    JOIN elemento_competencia ec ON ec.id = NEW.elemento_id
    WHERE x.id = NEW.examen_id AND x.paralelo_id = ec.paralelo_id
  ) THEN
    RAISE EXCEPTION 'El elemento de competencia no pertenece al mismo paralelo del examen'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_examen_elemento BEFORE INSERT OR UPDATE OR DELETE ON examen_elemento
  FOR EACH ROW EXECUTE FUNCTION comprobar_examen_elemento();

CREATE FUNCTION comprobar_ejercicio_elemento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM examen_elemento
    WHERE examen_id = NEW.examen_id AND elemento_id = NEW.elemento_id
  ) THEN
    RAISE EXCEPTION 'El ejercicio referencia un elemento de competencia que este examen no evalúa'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_ejercicio_elemento BEFORE INSERT OR UPDATE OF examen_id, elemento_id ON ejercicio
  FOR EACH ROW EXECUTE FUNCTION comprobar_ejercicio_elemento();

CREATE FUNCTION comprobar_ambito_generacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.paralelo_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM paralelo WHERE id = NEW.paralelo_id AND docente_materia_id = NEW.docente_materia_id
  ) THEN
    RAISE EXCEPTION 'El paralelo de la generación no pertenece al mismo docente_materia'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.examen_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM examen x JOIN paralelo p ON p.id = x.paralelo_id
    WHERE x.id = NEW.examen_id AND p.docente_materia_id = NEW.docente_materia_id
      AND (NEW.paralelo_id IS NULL OR x.paralelo_id = NEW.paralelo_id)
  ) THEN
    RAISE EXCEPTION 'El examen de la generación no pertenece al ámbito docente_materia o paralelo indicado'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_ambito_generacion BEFORE INSERT OR UPDATE ON generacion_ia
  FOR EACH ROW EXECUTE FUNCTION comprobar_ambito_generacion();

CREATE FUNCTION comprobar_fuente_generacion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM generacion_ia g
    JOIN fragmento_rag fr ON fr.id = NEW.fragmento_id
    JOIN material_rag mr ON mr.id = fr.material_id
    WHERE g.id = NEW.generacion_id
      AND mr.docente_materia_id = g.docente_materia_id
  ) THEN
    RAISE EXCEPTION 'El fragmento RAG pertenece a otro docente o asignatura'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_fuente_generacion BEFORE INSERT OR UPDATE ON fuente_generacion
  FOR EACH ROW EXECUTE FUNCTION comprobar_fuente_generacion();

CREATE FUNCTION comprobar_ingreso_cuadernillo() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_paralelo_examen UUID;
  v_estado_ciclo TEXT;
  v_paralelo_inscripcion UUID;
BEGIN
  SELECT paralelo_id, estado_ciclo INTO v_paralelo_examen, v_estado_ciclo
  FROM examen WHERE id = NEW.examen_id;

  SELECT paralelo_id INTO v_paralelo_inscripcion
  FROM inscripcion WHERE id = NEW.inscripcion_id;

  IF v_paralelo_examen IS NULL OR v_paralelo_inscripcion IS NULL OR v_paralelo_examen IS DISTINCT FROM v_paralelo_inscripcion THEN
    RAISE EXCEPTION 'La inscripción del estudiante no pertenece al paralelo del examen'
      USING ERRCODE = '23514';
  END IF;

  IF (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.version IS DISTINCT FROM OLD.version))
     AND v_estado_ciclo <> 'ABIERTO' THEN
    RAISE EXCEPTION 'No se admiten entregas nuevas cuando el examen está %', v_estado_ciclo
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER validar_ingreso_cuadernillo BEFORE INSERT OR UPDATE OF examen_id, inscripcion_id, version ON cuadernillo
  FOR EACH ROW EXECUTE FUNCTION comprobar_ingreso_cuadernillo();

CREATE FUNCTION comprobar_valoracion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  maximo NUMERIC(6,2);
  estado_actual TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT estado_proceso INTO estado_actual FROM cuadernillo WHERE id = OLD.cuadernillo_id FOR UPDATE;
    IF estado_actual = 'CONFIRMADO' THEN
      RAISE EXCEPTION 'Iniciar la revisión antes de modificar una valoración confirmada' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;

  SELECT j.puntaje_maximo, c.estado_proceso INTO maximo, estado_actual
  FROM cuadernillo c
  JOIN ejercicio j ON j.examen_id = c.examen_id
  WHERE c.id = NEW.cuadernillo_id AND j.id = NEW.ejercicio_id
  FOR UPDATE OF c;

  IF NOT FOUND OR estado_actual = 'CONFIRMADO'
    OR (maximo IS NOT NULL AND (NEW.puntaje_propuesto > maximo OR NEW.puntaje_final > maximo))
  THEN
    RAISE EXCEPTION 'Valoración incompatible con el cuadernillo, su estado o el máximo del ejercicio' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_valoracion BEFORE INSERT OR UPDATE OR DELETE ON valoracion_ejercicio
  FOR EACH ROW EXECUTE FUNCTION comprobar_valoracion();

CREATE FUNCTION comprobar_confirmacion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  limite NUMERIC(6,2);
  suma_maximos NUMERIC(6,2);
  total NUMERIC(6,2);
  pendientes INTEGER;
BEGIN
  IF NEW.estado_proceso <> 'CONFIRMADO' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.estado_proceso = 'CONFIRMADO' AND
    (OLD.puntaje_confirmado, OLD.examen_id, OLD.inscripcion_id, OLD.confirmado_por, OLD.confirmado_en)
    IS NOT DISTINCT FROM
    (NEW.puntaje_confirmado, NEW.examen_id, NEW.inscripcion_id, NEW.confirmado_por, NEW.confirmado_en)
    THEN RETURN NEW; END IF;

  SELECT x.puntaje_total INTO limite
  FROM examen x
  JOIN paralelo p ON p.id = x.paralelo_id
  JOIN docente_materia d ON d.id = p.docente_materia_id
  JOIN inscripcion i ON i.id = NEW.inscripcion_id AND i.paralelo_id = x.paralelo_id
  WHERE x.id = NEW.examen_id
    AND x.estado_referencia = 'CONFIRMADA'
    AND x.estado_ciclo IN ('ABIERTO', 'REABIERTO')
    AND d.docente_id = NEW.confirmado_por
    AND d.rubrica_confirmada_en IS NOT NULL
    AND d.rubrica_objeto_id IS NOT NULL;

  SELECT
    sum(j.puntaje_maximo),
    sum(v.puntaje_final),
    count(*) FILTER (
      WHERE v.accion_docente IS NULL
        OR v.puntaje_final IS NULL
        OR j.puntaje_maximo IS NULL
        OR v.puntaje_final > j.puntaje_maximo
        OR v.puntaje_propuesto > j.puntaje_maximo
        OR j.confirmado_en IS NULL
        OR j.solucion_objeto_id IS NULL
    )
  INTO suma_maximos, total, pendientes
  FROM ejercicio j
  LEFT JOIN valoracion_ejercicio v ON v.cuadernillo_id = NEW.id AND v.ejercicio_id = j.id
  WHERE j.examen_id = NEW.examen_id
    AND NOT EXISTS (
      SELECT 1 FROM ejercicio hijo
      WHERE hijo.examen_id = j.examen_id
        AND hijo.clave_ejercicio <> j.clave_ejercicio
        AND hijo.clave_ejercicio LIKE j.clave_ejercicio || '%'
        AND substring(hijo.clave_ejercicio FROM length(j.clave_ejercicio) + 1) ~ '^[.a-z]'
    );

  IF limite IS NULL OR suma_maximos IS DISTINCT FROM limite OR pendientes > 0 OR total IS NULL
    OR total > limite OR NEW.puntaje_confirmado IS DISTINCT FROM total OR EXISTS (
      SELECT 1 FROM valoracion_ejercicio v JOIN ejercicio j ON j.id = v.ejercicio_id
      WHERE v.cuadernillo_id = NEW.id AND j.examen_id <> NEW.examen_id
    )
  THEN
    RAISE EXCEPTION 'Hay ejercicios pendientes o la nota difiere de las valoraciones vigentes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_confirmacion BEFORE INSERT OR UPDATE ON cuadernillo
  FOR EACH ROW EXECUTE FUNCTION comprobar_confirmacion();

CREATE FUNCTION comprobar_envio_informe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM cuadernillo
    WHERE id = NEW.cuadernillo_id
      AND estado_proceso = 'CONFIRMADO'
      AND estado_informe = 'LISTO'
      AND informe_objeto_id = NEW.informe_objeto_id
  ) THEN
    RAISE EXCEPTION 'Solo se puede registrar un envío sobre un cuadernillo CONFIRMADO cuyo informe PDF vigente esté LISTO'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validar_envio_informe BEFORE INSERT ON envio_informe
  FOR EACH ROW EXECUTE FUNCTION comprobar_envio_informe();

CREATE VIEW v_resumen_errores_paralelo AS
WITH incidencia_por_cuadernillo AS (
  SELECT
    e.paralelo_id,
    ej.elemento_id,
    pd.ejercicio_id,
    ej.clave_ejercicio,
    pd.tipo_error_codigo,
    pd.cuadernillo_id,
    bool_or(pd.estado_paso = 'ERROR_INICIAL') AS persiste_error
  FROM paso_desarrollo pd
  JOIN cuadernillo c ON c.id = pd.cuadernillo_id
  JOIN ejercicio ej ON ej.id = pd.ejercicio_id
  JOIN examen e ON e.id = c.examen_id
  WHERE c.estado_proceso = 'CONFIRMADO'
    AND pd.ejercicio_id IS NOT NULL
    AND pd.tipo_error_codigo IS NOT NULL
    AND pd.estado_paso IN ('ERROR_INICIAL', 'RECTIFICADO')
  GROUP BY
    e.paralelo_id,
    ej.elemento_id,
    pd.ejercicio_id,
    ej.clave_ejercicio,
    pd.tipo_error_codigo,
    pd.cuadernillo_id
)
SELECT
  paralelo_id,
  elemento_id,
  ejercicio_id,
  clave_ejercicio,
  tipo_error_codigo,
  COUNT(*) AS respuestas_con_incidencia,
  COUNT(*) FILTER (WHERE NOT persiste_error) AS respuestas_rectificadas,
  COUNT(*) FILTER (WHERE persiste_error) AS respuestas_persistentes
FROM incidencia_por_cuadernillo
GROUP BY paralelo_id, elemento_id, ejercicio_id, clave_ejercicio, tipo_error_codigo;

CREATE FUNCTION evento_cuadernillo_estado_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'cuadernillo',
      'examenId', NEW.examen_id,
      'cuadernilloId', NEW.id,
      'cambio', CASE
        WHEN NEW.estado_informe = 'LISTO' AND NEW.estado_informe IS DISTINCT FROM OLD.estado_informe THEN 'informe'
        WHEN NEW.estado_proceso IN ('TRANSCRIBIENDO', 'VERIFICANDO') OR NEW.estado_informe = 'PENDIENTE' THEN 'avance'
        ELSE 'estado'
      END
    )::text
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER evento_cuadernillo_estado AFTER UPDATE OF estado_proceso, estado_informe ON cuadernillo
  FOR EACH ROW
  WHEN (NEW.estado_proceso IS DISTINCT FROM OLD.estado_proceso OR NEW.estado_informe IS DISTINCT FROM OLD.estado_informe)
  EXECUTE FUNCTION evento_cuadernillo_estado_fn();

CREATE FUNCTION evento_cuadernillo_pagina_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'cuadernillo',
      'examenId', c.examen_id,
      'cuadernilloId', c.id,
      'cambio', 'avance'
    )::text
  )
  FROM cuadernillo c
  WHERE c.id = NEW.cuadernillo_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evento_cuadernillo_pagina AFTER UPDATE OF transcripcion_objeto_id ON cuadernillo_pagina
  FOR EACH ROW
  WHEN (NEW.transcripcion_objeto_id IS DISTINCT FROM OLD.transcripcion_objeto_id AND NEW.transcripcion_objeto_id IS NOT NULL)
  EXECUTE FUNCTION evento_cuadernillo_pagina_fn();

CREATE FUNCTION evento_cuadernillo_recepcion_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.version > OLD.version THEN
    PERFORM pg_notify(
      'magnalia_exam_events',
      json_build_object(
        'tipo', 'cuadernillo',
        'examenId', NEW.examen_id,
        'cuadernilloId', NEW.id,
        'cambio', 'recepcion'
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evento_cuadernillo_recepcion AFTER INSERT OR UPDATE OF version ON cuadernillo
  FOR EACH ROW
  EXECUTE FUNCTION evento_cuadernillo_recepcion_fn();

CREATE FUNCTION evento_examen_estado_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.referencia_version IS DISTINCT FROM OLD.referencia_version AND NEW.referencia_version IS NOT NULL THEN
    PERFORM pg_notify(
      'magnalia_exam_events',
      json_build_object(
        'tipo', 'referencia',
        'examenId', NEW.id,
        'cambio', 'version'
      )::text
    );
  END IF;
  IF NEW.estado_referencia IS DISTINCT FROM OLD.estado_referencia THEN
    PERFORM pg_notify(
      'magnalia_exam_events',
      json_build_object(
        'tipo', 'referencia',
        'examenId', NEW.id,
        'cambio', 'estado'
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER evento_examen_estado AFTER UPDATE OF estado_referencia, referencia_version ON examen
  FOR EACH ROW
  WHEN (NEW.estado_referencia IS DISTINCT FROM OLD.estado_referencia OR NEW.referencia_version IS DISTINCT FROM OLD.referencia_version)
  EXECUTE FUNCTION evento_examen_estado_fn();
`;
