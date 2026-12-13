import { isValidUuid } from '../../src/common/validation/uuid.js';

export interface OpenApiSchemaNode {
  $ref?: string;
  allOf?: OpenApiSchemaNode[];
  oneOf?: OpenApiSchemaNode[];
  enum?: unknown[];
  type?: string;
  format?: string;
  required?: string[];
  properties?: Record<string, OpenApiSchemaNode>;
  items?: OpenApiSchemaNode;
  nullable?: boolean;
}

export interface OpenApiResponseSpec {
  description?: string;
  headers?: Record<string, unknown>;
  content?: Record<string, { schema?: OpenApiSchemaNode }>;
}

export interface OpenApiOperationSpec {
  security?: Array<Record<string, unknown>>;
  responses: Record<string, OpenApiResponseSpec>;
}

export interface OpenApiDocumentSpec {
  paths: Record<string, Record<string, OpenApiOperationSpec>>;
  components: {
    securitySchemes: Record<string, Record<string, unknown>>;
    schemas: Record<string, OpenApiSchemaNode>;
  };
}

function resolveSchema(
  doc: OpenApiDocumentSpec,
  schema: OpenApiSchemaNode,
): OpenApiSchemaNode {
  if (!schema.$ref) {
    return schema;
  }
  const prefix = '#/components/schemas/';
  if (!schema.$ref.startsWith(prefix)) {
    throw new Error(`Referencia OpenAPI no soportada: ${schema.$ref}`);
  }
  const name = schema.$ref.slice(prefix.length);
  const resolved = doc.components.schemas[name];
  if (!resolved) {
    throw new Error(`Esquema OpenAPI no encontrado: ${name}`);
  }
  return resolved;
}

function validateValue(
  doc: OpenApiDocumentSpec,
  rawSchema: OpenApiSchemaNode,
  value: unknown,
  pathLabel: string,
  errors: string[],
): void {
  const schema = resolveSchema(doc, rawSchema);

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    for (const subSchema of schema.allOf) {
      validateValue(doc, subSchema, value, pathLabel, errors);
    }
    return;
  }

  if (value === null) {
    if (!schema.nullable) {
      errors.push(`${pathLabel}: valor null no permitido por el esquema.`);
    }
    return;
  }

  if (schema.oneOf) {
    const matches = schema.oneOf.filter((branch) => {
      const failures: string[] = [];
      validateValue(doc, branch, value, pathLabel, failures);
      return failures.length === 0;
    });
    if (matches.length !== 1) {
      errors.push(`${pathLabel}: se esperaba exactamente una alternativa del esquema.`);
    }
    return;
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${pathLabel}: valor fuera de las opciones declaradas.`);
    return;
  }

  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(
        `${pathLabel}: se esperaba array y se recibio ${typeof value}.`,
      );
      return;
    }
    if (schema.items) {
      value.forEach((item, index) => {
        validateValue(doc, schema.items!, item, `${pathLabel}[${index}]`, errors);
      });
    }
    return;
  }

  if (schema.type === 'object' || schema.properties) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      errors.push(
        `${pathLabel}: se esperaba object y se recibio ${typeof value}.`,
      );
      return;
    }

    const record = value as Record<string, unknown>;
    const requiredFields = schema.required ?? [];
    for (const reqField of requiredFields) {
      if (!(reqField in record) || record[reqField] === undefined) {
        errors.push(`${pathLabel}.${reqField}: campo obligatorio ausente.`);
      }
    }

    const properties = schema.properties ?? {};
    for (const [propName, propSchema] of Object.entries(properties)) {
      if (propName in record && record[propName] !== undefined) {
        validateValue(
          doc,
          propSchema,
          record[propName],
          `${pathLabel}.${propName}`,
          errors,
        );
      }
    }

    for (const currentKey of Object.keys(record)) {
      if (!(currentKey in properties)) {
        errors.push(
          `${pathLabel}.${currentKey}: propiedad no declarada en el contrato.`,
        );
      }
    }
    return;
  }

  if (schema.type === 'string') {
    if (typeof value !== 'string') {
      errors.push(
        `${pathLabel}: se esperaba string y se recibio ${typeof value}.`,
      );
      return;
    }
    const textValue: string = value;
    if (schema.format === 'uuid' && !isValidUuid(textValue)) {
      errors.push(
        `${pathLabel}: se esperaba formato uuid y se recibio "${textValue}".`,
      );
    }
    return;
  }

  if (schema.type === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) {
      errors.push(
        `${pathLabel}: se esperaba number y se recibio ${typeof value}.`,
      );
    }
    return;
  }

  if (schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push(
        `${pathLabel}: se esperaba integer y se recibio ${typeof value}.`,
      );
    }
    return;
  }

  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') {
      errors.push(
        `${pathLabel}: se esperaba boolean y se recibio ${typeof value}.`,
      );
    }
  }
}

export function validateResponseAgainstOpenApi(params: {
  doc: OpenApiDocumentSpec;
  method: 'get' | 'post' | 'delete';
  routePath: string;
  statusCode: number;
  body: unknown;
  rawText?: string;
  headers?: Record<string, unknown>;
  expectBody?: 'json' | 'empty' | 'binary';
  contentType?: string;
}): string[] {
  const { doc, method, routePath, statusCode, body, rawText, headers } = params;
  const expectBody =
    params.expectBody ??
    (statusCode === 204 || statusCode === 302 ? 'empty' : 'json');
  const errors: string[] = [];

  const pathItem = doc.paths[routePath];
  const operation = pathItem?.[method];
  if (!operation) {
    return [
      `Operacion no declarada en OpenAPI: ${method.toUpperCase()} ${routePath}`,
    ];
  }

  const responseSpec = operation.responses[String(statusCode)];
  if (!responseSpec) {
    return [
      `Estado ${statusCode} no declarado para ${method.toUpperCase()} ${routePath}`,
    ];
  }

  if (responseSpec.headers && headers) {
    const normalizedHeaderNames = new Set(
      Object.keys(headers).map((name) => name.toLowerCase()),
    );
    for (const expectedHeader of Object.keys(responseSpec.headers)) {
      if (!normalizedHeaderNames.has(expectedHeader.toLowerCase())) {
        errors.push(
          `${method.toUpperCase()} ${routePath} (${statusCode}): falta cabecera declarada "${expectedHeader}".`,
        );
      }
    }
  }

  if (expectBody === 'binary') {
    const normalizedType = params.contentType?.split(';')[0]?.trim().toLowerCase();
    if (!normalizedType || !responseSpec.content?.[normalizedType]) {
      errors.push(
        `${method.toUpperCase()} ${routePath} (${statusCode}): tipo binario "${normalizedType ?? ''}" no declarado en OpenAPI.`,
      );
    }
    return errors;
  }

  const jsonSchema = responseSpec.content?.['application/json']?.schema;

  if (expectBody === 'empty') {
    if (responseSpec.content?.['application/json']) {
      errors.push(
        `${method.toUpperCase()} ${routePath} (${statusCode}): no debe declarar cuerpo application/json.`,
      );
    }
    if (statusCode === 204) {
      if (rawText !== undefined && rawText.length > 0) {
        errors.push(
          `${method.toUpperCase()} ${routePath} (204): se esperaba cuerpo vacio y se recibio texto.`,
        );
      } else if (
        body !== undefined &&
        body !== '' &&
        !(
          typeof body === 'object' &&
          body !== null &&
          !Array.isArray(body) &&
          Object.keys(body as Record<string, unknown>).length === 0
        )
      ) {
        errors.push(
          `${method.toUpperCase()} ${routePath} (204): se esperaba respuesta sin cuerpo.`,
        );
      }
    }
    return errors;
  }

  if (!jsonSchema) {
    errors.push(
      `${method.toUpperCase()} ${routePath} (${statusCode}): falta esquema application/json obligatorio en OpenAPI.`,
    );
    return errors;
  }

  validateValue(
    doc,
    jsonSchema,
    body,
    `${method.toUpperCase()} ${routePath} (${statusCode})`,
    errors,
  );

  return errors;
}
