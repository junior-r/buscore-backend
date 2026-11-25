/** Kind of AI work. Routing is decided per task class (proposal §5.11). */
export const TASK_CLASSES = ['ENRICHMENT', 'SCHEMATIC', 'QA', 'VOICE_ANSWER', 'UTILITY'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];

/** Who triggered the request. claude-cli may only serve OWNER and SYSTEM (subscription terms). */
export const REQUEST_ORIGINS = ['OWNER', 'SYSTEM', 'MEMBER'] as const;
export type RequestOrigin = (typeof REQUEST_ORIGINS)[number];
