/** Public API of the AI gateway: the two generator ports and their types. */
export {
  AiUnavailable,
  STRUCTURED_GENERATOR,
  TEXT_GENERATOR,
  type GenerationContext,
  type GenerationResult,
  type StructuredGenerator,
  type StructuredRequest,
  type TextEvent,
  type TextGenerator,
  type TextRequest,
} from './ports/generators.port';
export { redactText, relabelSpeakers } from '../domain/privacy-filter';
export type { RequestOrigin, TaskClass } from '../domain/task-class';
export { toContractJsonSchema } from './strict-json-schema';
