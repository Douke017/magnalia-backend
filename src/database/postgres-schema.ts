// Esquema relacional normalizado (3FN) de Magnalia para PostgreSQL 16+.
export const POSTGRES_SCHEMA = `
CREATE TABLE persona (
  id UUID PRIMARY KEY NOT NULL,
  correo_universitario TEXT NOT NULL UNIQUE,
  nombre_completo TEXT NOT NULL,
  perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
  google_sub TEXT NULL UNIQUE,
  creado_en TIMESTAMPTZ NOT NULL
);

CREATE TABLE materia (
  id UUID PRIMARY KEY NOT NULL,
  codigo TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  codigo_norm TEXT NOT NULL UNIQUE CHECK (length(trim(codigo_norm)) > 0)
);

CREATE TABLE semestre (
  id UUID PRIMARY KEY NOT NULL,
  periodo TEXT NOT NULL UNIQUE,
  vigente BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE paralelo (
  id UUID PRIMARY KEY NOT NULL,
  materia_id UUID NOT NULL REFERENCES materia(id) ON DELETE RESTRICT,
  semestre_id UUID NOT NULL REFERENCES semestre(id) ON DELETE RESTRICT,
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
  designacion TEXT NOT NULL CHECK (length(trim(designacion)) > 0),
  designacion_norm TEXT NOT NULL CHECK (length(trim(designacion_norm)) > 0),
  UNIQUE (materia_id, semestre_id, designacion_norm)
);

CREATE TABLE sesion (
  id UUID PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE CASCADE,
  creada_en TIMESTAMPTZ NOT NULL,
  expira_en TIMESTAMPTZ NOT NULL,
  revocada_en TIMESTAMPTZ NULL
);

CREATE TABLE elemento_competencia (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  nombre TEXT NOT NULL CHECK (length(trim(nombre)) > 0),
  nombre_norm TEXT NOT NULL CHECK (length(trim(nombre_norm)) > 0),
  creado_en TIMESTAMPTZ NOT NULL,
  UNIQUE (paralelo_id, nombre_norm),
  UNIQUE (paralelo_id, id)
);

CREATE TABLE inscripcion (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  persona_id UUID NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
  creado_en TIMESTAMPTZ NOT NULL,
  UNIQUE (paralelo_id, persona_id),
  UNIQUE (paralelo_id, id)
);

CREATE TABLE objeto_privado (
  id UUID PRIMARY KEY NOT NULL,
  proposito TEXT NOT NULL CHECK (proposito IN ('ENUNCIADO', 'PAGINA_CUADERNILLO', 'INFORME_PDF')),
  clave_almacenamiento TEXT NOT NULL UNIQUE CHECK (length(trim(clave_almacenamiento)) > 0),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  tamano_bytes INTEGER NOT NULL CHECK (tamano_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  estado TEXT NOT NULL CHECK (estado IN ('PENDIENTE', 'CONFIRMADO', 'ELIMINADO')),
  creado_en TIMESTAMPTZ NOT NULL,
  confirmado_en TIMESTAMPTZ NULL,
  reconciliacion_en TIMESTAMPTZ NULL,
  reserva_expira_en TIMESTAMPTZ NULL,
  UNIQUE (id, proposito)
);

CREATE TABLE examen (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL REFERENCES paralelo(id) ON DELETE RESTRICT,
  tipo TEXT NOT NULL DEFAULT 'REGULAR' CHECK (tipo IN ('REGULAR', 'RECUPERATORIO')),
  objeto_enunciado_id UUID NOT NULL UNIQUE,
  proposito_objeto TEXT NOT NULL GENERATED ALWAYS AS ('ENUNCIADO') STORED,
  titulo TEXT NOT NULL CHECK (length(trim(titulo)) > 0),
  puntaje_maximo DOUBLE PRECISION CHECK (puntaje_maximo IS NULL OR (puntaje_maximo > 0 AND puntaje_maximo <= 1000)),
  estado_referencia TEXT NOT NULL CHECK (estado_referencia IN ('EN_COLA', 'PROCESANDO', 'LISTA', 'REQUIERE_REVISION', 'FALLIDA')),
  incidencia_codigo TEXT CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN ('DEPENDENCIA_TEMPORAL', 'LECTURA_DUDOSA', 'REFERENCIA_INCOMPLETA', 'RESULTADO_INVALIDO', 'COMPILACION_FALLIDA')),
  incidencia_mensaje TEXT CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
  incidencia_reintentable BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMPTZ NOT NULL,
  actualizado_en TIMESTAMPTZ NOT NULL,
  UNIQUE (paralelo_id, id),
  FOREIGN KEY (objeto_enunciado_id, proposito_objeto)
    REFERENCES objeto_privado(id, proposito) ON DELETE RESTRICT
);

CREATE TABLE examen_elemento (
  paralelo_id UUID NOT NULL,
  examen_id UUID NOT NULL,
  elemento_id UUID NOT NULL,
  PRIMARY KEY (examen_id, elemento_id),
  FOREIGN KEY (paralelo_id, examen_id)
    REFERENCES examen(paralelo_id, id) ON DELETE CASCADE,
  FOREIGN KEY (paralelo_id, elemento_id)
    REFERENCES elemento_competencia(paralelo_id, id) ON DELETE RESTRICT
);

CREATE TABLE referencia_examen (
  id UUID PRIMARY KEY NOT NULL,
  examen_id UUID NOT NULL REFERENCES examen(id) ON DELETE RESTRICT,
  objeto_enunciado_id UUID NOT NULL,
  proposito_objeto TEXT NOT NULL GENERATED ALWAYS AS ('ENUNCIADO') STORED,
  modelo TEXT NOT NULL CHECK (length(trim(modelo)) > 0),
  ejercicios_json JSONB NOT NULL CHECK (jsonb_typeof(ejercicios_json) = 'array' AND jsonb_array_length(ejercicios_json) > 0),
  creado_en TIMESTAMPTZ NOT NULL,
  vigente BOOLEAN NOT NULL DEFAULT TRUE,
  FOREIGN KEY (objeto_enunciado_id, proposito_objeto)
    REFERENCES objeto_privado(id, proposito) ON DELETE RESTRICT
);

CREATE TABLE cuadernillo (
  id UUID PRIMARY KEY NOT NULL,
  paralelo_id UUID NOT NULL,
  examen_id UUID NOT NULL,
  inscripcion_id UUID NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  huella_paginas TEXT NOT NULL CHECK (length(huella_paginas) = 64),
  estado TEXT NOT NULL CHECK (estado IN (
    'EN_COLA',
    'TRANSCRIBIENDO',
    'ESPERA_REFERENCIA',
    'REQUIERE_REVISION',
    'COMPARANDO',
    'GENERANDO_PDF',
    'LISTO',
    'FALLIDO'
  )),
  puntaje_estimado DOUBLE PRECISION CHECK (puntaje_estimado IS NULL OR (puntaje_estimado >= 0 AND puntaje_estimado <= 1000)),
  incidencia_codigo TEXT CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN (
    'DEPENDENCIA_TEMPORAL',
    'LECTURA_DUDOSA',
    'REFERENCIA_INCOMPLETA',
    'RESULTADO_INVALIDO',
    'COMPILACION_FALLIDA'
  )),
  incidencia_mensaje TEXT CHECK (incidencia_mensaje IS NULL OR length(trim(incidencia_mensaje)) > 0),
  incidencia_reintentable BOOLEAN NOT NULL DEFAULT FALSE,
  informe_disponible BOOLEAN NOT NULL DEFAULT FALSE,
  referencia_comparada_id UUID REFERENCES referencia_examen(id) ON DELETE RESTRICT,
  modelo_comparacion TEXT,
  hojas_completas BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMPTZ NOT NULL,
  actualizado_en TIMESTAMPTZ NOT NULL,
  UNIQUE (examen_id, inscripcion_id, version),
  UNIQUE (examen_id, inscripcion_id, huella_paginas),
  CHECK (informe_disponible = FALSE OR estado = 'LISTO'),
  FOREIGN KEY (paralelo_id, examen_id)
    REFERENCES examen(paralelo_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (paralelo_id, inscripcion_id)
    REFERENCES inscripcion(paralelo_id, id) ON DELETE RESTRICT
);

CREATE TABLE cuadernillo_pagina (
  id UUID PRIMARY KEY NOT NULL,
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE RESTRICT,
  numero INTEGER NOT NULL CHECK (numero >= 1 AND numero <= 10),
  objeto_id UUID NOT NULL UNIQUE,
  proposito_objeto TEXT NOT NULL GENERATED ALWAYS AS ('PAGINA_CUADERNILLO') STORED,
  creado_en TIMESTAMPTZ NOT NULL,
  UNIQUE (cuadernillo_id, numero),
  FOREIGN KEY (objeto_id, proposito_objeto)
    REFERENCES objeto_privado(id, proposito) ON DELETE RESTRICT
);

CREATE TABLE cuadernillo_transcripcion_pagina (
  cuadernillo_id UUID NOT NULL,
  numero INTEGER NOT NULL,
  modelo TEXT NOT NULL CHECK (length(trim(modelo)) > 0),
  pasos_json JSONB NOT NULL CHECK (jsonb_typeof(pasos_json) = 'array'),
  creado_en TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (cuadernillo_id, numero),
  FOREIGN KEY (cuadernillo_id, numero)
    REFERENCES cuadernillo_pagina(cuadernillo_id, numero) ON DELETE RESTRICT
);

CREATE TABLE cuadernillo_valoracion_item (
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  ejercicio_id UUID NOT NULL,
  orden INTEGER NOT NULL CHECK (orden >= 1),
  ejercicio TEXT NOT NULL CHECK (length(trim(ejercicio)) > 0),
  estado TEXT NOT NULL CHECK (estado IN ('CORRECTO', 'INCORRECTO', 'INCONCLUSO', 'PENDIENTE')),
  motivo TEXT NOT NULL,
  resultado_esperado TEXT NULL,
  resultado_leido TEXT NULL,
  puntaje_maximo DOUBLE PRECISION NULL CHECK (puntaje_maximo IS NULL OR (puntaje_maximo > 0 AND puntaje_maximo <= 1000)),
  puntos DOUBLE PRECISION NULL CHECK (puntos IS NULL OR (puntos >= 0 AND puntos <= 1000)),
  evidencia_pagina INTEGER NULL CHECK (evidencia_pagina IS NULL OR evidencia_pagina >= 1),
  evidencia_paso INTEGER NULL CHECK (evidencia_paso IS NULL OR evidencia_paso >= 1),
  evidencia_ejercicio TEXT NULL,
  PRIMARY KEY (cuadernillo_id, ejercicio_id)
);

CREATE TABLE cuadernillo_observacion (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  cuadernillo_id UUID NOT NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  ejercicio TEXT NOT NULL CHECK (length(trim(ejercicio)) > 0),
  pagina INTEGER NOT NULL CHECK (pagina >= 1),
  paso INTEGER NOT NULL CHECK (paso >= 1),
  categoria TEXT NOT NULL CHECK (categoria IN ('ERROR_SUSTENTADO', 'DUDA_DE_LECTURA', 'PROCEDIMIENTO_POR_REVISAR')),
  detalle TEXT NOT NULL CHECK (length(trim(detalle)) > 0)
);

CREATE TABLE informe_cuadernillo (
  cuadernillo_id UUID PRIMARY KEY NOT NULL REFERENCES cuadernillo(id) ON DELETE RESTRICT,
  objeto_id UUID NOT NULL UNIQUE,
  proposito_objeto TEXT NOT NULL GENERATED ALWAYS AS ('INFORME_PDF') STORED,
  creado_en TIMESTAMPTZ NOT NULL,
  FOREIGN KEY (objeto_id, proposito_objeto)
    REFERENCES objeto_privado(id, proposito) ON DELETE RESTRICT
);

CREATE TABLE clave_idempotencia (
  docente_id UUID NOT NULL REFERENCES persona(id) ON DELETE RESTRICT,
  tipo_operacion TEXT NOT NULL CHECK (length(trim(tipo_operacion)) > 0),
  clave UUID NOT NULL,
  huella_solicitud TEXT NOT NULL CHECK (length(huella_solicitud) = 64),
  examen_id UUID NULL REFERENCES examen(id) ON DELETE CASCADE,
  cuadernillo_id UUID NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  referencia_id UUID NULL REFERENCES referencia_examen(id) ON DELETE RESTRICT,
  creado_en TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (docente_id, tipo_operacion, clave),
  CONSTRAINT chk_clave_idempotencia_objetivo CHECK (
    (examen_id IS NOT NULL AND cuadernillo_id IS NULL AND referencia_id IS NULL)
    OR (examen_id IS NULL AND cuadernillo_id IS NOT NULL AND referencia_id IS NULL)
    OR (examen_id IS NOT NULL AND cuadernillo_id IS NULL AND referencia_id IS NOT NULL)
  )
);

CREATE TABLE trabajo_cola (
  id UUID PRIMARY KEY NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('REFERENCIA_EXAMEN', 'PROCESAR_CUADERNILLO')),
  examen_id UUID NULL REFERENCES examen(id) ON DELETE CASCADE,
  cuadernillo_id UUID NULL REFERENCES cuadernillo(id) ON DELETE CASCADE,
  estado TEXT NOT NULL CHECK (estado IN ('EN_COLA', 'PROCESANDO', 'COMPLETADO', 'FALLIDO', 'REQUIERE_REVISION')),
  intentos INTEGER NOT NULL DEFAULT 0 CHECK (intentos >= 0),
  max_intentos INTEGER NOT NULL CHECK (max_intentos >= 1),
  lease_token TEXT,
  lease_expira_en TIMESTAMPTZ,
  disponible_en TIMESTAMPTZ NOT NULL,
  ultimo_error_codigo TEXT,
  etapa_cuadernillo TEXT CHECK (etapa_cuadernillo IN ('TRANSCRIBIENDO', 'COMPARANDO', 'GENERANDO_PDF')),
  creado_en TIMESTAMPTZ NOT NULL,
  actualizado_en TIMESTAMPTZ NOT NULL,
  CHECK (
    (tipo = 'REFERENCIA_EXAMEN' AND examen_id IS NOT NULL AND cuadernillo_id IS NULL)
    OR (tipo = 'PROCESAR_CUADERNILLO' AND cuadernillo_id IS NOT NULL AND examen_id IS NULL)
  )
);

CREATE INDEX idx_cuadernillo_examen_actualizado
  ON cuadernillo(examen_id, actualizado_en DESC, version DESC);
CREATE INDEX idx_cuadernillo_examen_inscripcion
  ON cuadernillo(examen_id, inscripcion_id, version DESC);
CREATE INDEX idx_cuadernillo_inscripcion_id
  ON cuadernillo(paralelo_id, inscripcion_id);
CREATE INDEX idx_cuadernillo_referencia_comparada
  ON cuadernillo(referencia_comparada_id);
CREATE INDEX idx_cuadernillo_pagina_objeto
  ON cuadernillo_pagina(objeto_id);
CREATE INDEX idx_cuadernillo_valoracion_item_orden
  ON cuadernillo_valoracion_item(cuadernillo_id, orden);
CREATE INDEX idx_cuadernillo_observacion_cuadernillo
  ON cuadernillo_observacion(cuadernillo_id, pagina, paso);
CREATE INDEX idx_cuadernillo_observacion_categoria
  ON cuadernillo_observacion(categoria, ejercicio);
CREATE INDEX idx_examen_elemento_elemento
  ON examen_elemento(elemento_id);
CREATE INDEX idx_examen_paralelo_actualizado
  ON examen(paralelo_id, actualizado_en DESC);
CREATE INDEX idx_inscripcion_persona_id
  ON inscripcion(persona_id);
CREATE INDEX idx_objeto_privado_pendiente
  ON objeto_privado(estado, creado_en)
  WHERE estado = 'PENDIENTE';
CREATE INDEX idx_objeto_privado_reconciliacion
  ON objeto_privado(estado, reconciliacion_en, creado_en)
  WHERE estado = 'PENDIENTE';
CREATE INDEX idx_objeto_privado_reserva_pendiente
  ON objeto_privado(estado, reserva_expira_en)
  WHERE estado = 'PENDIENTE' AND reserva_expira_en IS NOT NULL;
CREATE INDEX idx_paralelo_docente_id ON paralelo(docente_id);
CREATE INDEX idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);
CREATE INDEX idx_referencia_examen_id ON referencia_examen(examen_id);
CREATE INDEX idx_referencia_objeto_enunciado ON referencia_examen(objeto_enunciado_id);
CREATE UNIQUE INDEX idx_referencia_vigente ON referencia_examen(examen_id) WHERE vigente = TRUE;
CREATE UNIQUE INDEX idx_semestre_unico_vigente ON semestre(vigente) WHERE vigente = TRUE;
CREATE INDEX idx_sesion_docente_id ON sesion(docente_id);
CREATE INDEX idx_sesion_expira_en ON sesion(expira_en);
CREATE INDEX idx_clave_idempotencia_examen_id ON clave_idempotencia(examen_id);
CREATE INDEX idx_clave_idempotencia_cuadernillo_id ON clave_idempotencia(cuadernillo_id);
CREATE INDEX idx_clave_idempotencia_referencia_id ON clave_idempotencia(referencia_id);
CREATE UNIQUE INDEX idx_trabajo_cola_examen ON trabajo_cola(examen_id) WHERE examen_id IS NOT NULL;
CREATE UNIQUE INDEX idx_trabajo_cola_cuadernillo ON trabajo_cola(cuadernillo_id) WHERE cuadernillo_id IS NOT NULL;
CREATE INDEX idx_trabajo_cola_reclamable
  ON trabajo_cola(tipo, estado, disponible_en, lease_expira_en);
CREATE INDEX idx_trabajo_cola_activa
  ON trabajo_cola(tipo, creado_en, disponible_en)
  WHERE estado IN ('EN_COLA', 'PROCESANDO');
CREATE UNIQUE INDEX persona_correo_normalizado ON persona (lower(correo_universitario));

CREATE FUNCTION evento_cuadernillo_estado_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'cuadernillo',
      'examenId', NEW.examen_id,
      'cuadernilloId', NEW.id,
      'cambio', CASE
        WHEN NEW.informe_disponible = TRUE THEN 'informe'
        WHEN NEW.estado IN ('TRANSCRIBIENDO', 'COMPARANDO', 'GENERANDO_PDF') THEN 'avance'
        ELSE 'estado'
      END
    )::text
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER evento_cuadernillo_estado AFTER UPDATE OF estado, informe_disponible ON cuadernillo
  FOR EACH ROW
  WHEN (NEW.estado IS DISTINCT FROM OLD.estado OR NEW.informe_disponible IS DISTINCT FROM OLD.informe_disponible)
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
CREATE TRIGGER evento_cuadernillo_pagina AFTER INSERT ON cuadernillo_transcripcion_pagina
  FOR EACH ROW
  EXECUTE FUNCTION evento_cuadernillo_pagina_fn();

CREATE FUNCTION evento_cuadernillo_recepcion_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'cuadernillo',
      'examenId', NEW.examen_id,
      'cuadernilloId', NEW.id,
      'cambio', 'recepcion'
    )::text
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER evento_cuadernillo_recepcion AFTER INSERT ON cuadernillo
  FOR EACH ROW
  EXECUTE FUNCTION evento_cuadernillo_recepcion_fn();

CREATE FUNCTION evento_examen_estado_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'referencia',
      'examenId', NEW.id,
      'cambio', 'estado'
    )::text
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER evento_examen_estado AFTER UPDATE OF estado_referencia ON examen
  FOR EACH ROW
  WHEN (NEW.estado_referencia IS DISTINCT FROM OLD.estado_referencia)
  EXECUTE FUNCTION evento_examen_estado_fn();

CREATE FUNCTION evento_referencia_version_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'magnalia_exam_events',
    json_build_object(
      'tipo', 'referencia',
      'examenId', NEW.examen_id,
      'cambio', 'version'
    )::text
  );
  RETURN NEW;
END;
$$;
CREATE TRIGGER evento_referencia_version AFTER INSERT ON referencia_examen
  FOR EACH ROW
  WHEN (NEW.vigente = TRUE)
  EXECUTE FUNCTION evento_referencia_version_fn();

CREATE FUNCTION referencia_conservada_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Reference versions must be retained' USING ERRCODE = '23514';
  RETURN OLD;
END;
$$;
CREATE TRIGGER referencia_conservada BEFORE DELETE ON referencia_examen
  FOR EACH ROW
  EXECUTE FUNCTION referencia_conservada_fn();

CREATE FUNCTION referencia_inmutable_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Reference versions are immutable' USING ERRCODE = '23514';
  RETURN NEW;
END;
$$;
CREATE TRIGGER referencia_inmutable BEFORE UPDATE OF id, examen_id, objeto_enunciado_id, modelo, ejercicios_json, creado_en ON referencia_examen
  FOR EACH ROW
  EXECUTE FUNCTION referencia_inmutable_fn();
`;
