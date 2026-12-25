import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  API_PREFIX,
  SWAGGER_JSON_PATH,
  SWAGGER_UI_PATH,
} from './common/constants/app.constants.js';
import { ApiExceptionFilter } from './common/filters/http-exception.filter.js';
import { APP_CONFIG_KEY, type AppConfig } from './config/app.config.js';
import { createOpenApiDocument } from './openapi/openapi-document.js';

export function configureApplication(app: INestApplication): AppConfig {
  const config = app.get<AppConfig>(APP_CONFIG_KEY);
  const expressApp = app.getHttpAdapter().getInstance() as express.Express;

  expressApp.set('trust proxy', config.trustProxy);

  if (config.corsOrigin) {
    app.enableCors({
      origin: config.corsOrigin,
      credentials: true,
      exposedHeaders: ['Location', 'Content-Disposition'],
    });
  }

  app.use(cookieParser());

  expressApp.get(`/${API_PREFIX}/health`, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ status: 'ok' });
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const isSwaggerDoc =
      req.path === `/${SWAGGER_UI_PATH}` ||
      req.path.startsWith(`/${SWAGGER_UI_PATH}/`) ||
      req.path === `/${SWAGGER_JSON_PATH}`;
    if (req.path.startsWith(`/${API_PREFIX}/`) && !isSwaggerDoc) {
      res.setHeader(
        'Cache-Control',
        'no-store, no-cache, must-revalidate, private',
      );
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  app.setGlobalPrefix(API_PREFIX);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalFilters(new ApiExceptionFilter());

  if (config.swaggerEnabled) {
    const document = createOpenApiDocument(app);
    SwaggerModule.setup(SWAGGER_UI_PATH, app, document, {
      jsonDocumentUrl: SWAGGER_JSON_PATH,
      swaggerOptions: {
        withCredentials: true,
        persistAuthorization: false,
      },
    });
  }

  if (config.frontendDistPath) {
    const resolvedDist = resolve(config.frontendDistPath);
    const indexPath = join(resolvedDist, 'index.html');
    if (existsSync(indexPath)) {
      const expressApp = app.getHttpAdapter().getInstance() as express.Express;
      expressApp.use(
        express.static(resolvedDist, {
          index: false,
        }),
      );
      expressApp.use((req: Request, res: Response, next: NextFunction) => {
        if (
          req.method !== 'GET' ||
          req.path.startsWith(`/${API_PREFIX}`) ||
          extname(req.path).length > 0
        ) {
          next();
          return;
        }
        res.sendFile(indexPath);
      });
    }
  }

  return config;
}
