import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap/create-app';
import { ConfigError, loadConfig } from './config/load-config';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  let loaded;
  try {
    loaded = loadConfig();
  } catch (error) {
    // Config errors are fatal by design: never start in a state that could bill money.
    logger.error(error instanceof ConfigError ? error.message : error);
    process.exit(1);
  }
  const { config, freeFirst } = loaded;
  logger.log(freeFirst.summary);
  freeFirst.warnings.forEach((w) => logger.warn(w));

  const app = await createApp(config);
  await app.listen(config.env.PORT, '0.0.0.0');
  logger.log(`buscore-api listening on :${config.env.PORT}`);
}

void bootstrap();
