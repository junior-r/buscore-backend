import { TranscriptionProviderError, type ProviderErrorCategory } from '../../domain/provider-error';
import type { RemoteFailure } from '../../domain/remote-job';
import { avraErrorSchema } from './avra.schemas';

/** Avra error codes → BusCore categories (PROJECT_PROPOSAL §6.6). */
const BY_CODE: Record<string, ProviderErrorCategory> = {
  QUOTA_EXCEEDED: 'PROVIDER_QUOTA',
  API_TOKEN_INVALID: 'PROVIDER_AUTH',
  API_TOKEN_SCOPE: 'PROVIDER_AUTH',
  API_TOKEN_OWNER_INACTIVE: 'PROVIDER_AUTH',
  UNAUTHENTICATED: 'PROVIDER_AUTH',
  FILE_TOO_LARGE: 'INPUT_REJECTED',
  UNSUPPORTED_FILE_TYPE: 'INPUT_REJECTED',
  EMPTY_FILE: 'INPUT_REJECTED',
  FILENAME_REQUIRED: 'INPUT_REJECTED',
};

export async function errorFromResponse(res: Response, what: string): Promise<TranscriptionProviderError> {
  let code: string | undefined;
  try {
    code = avraErrorSchema.parse(JSON.parse(await res.text())).code;
  } catch {
    code = undefined;
  }
  const category: ProviderErrorCategory =
    (code ? BY_CODE[code] : undefined) ??
    (res.status === 429
      ? 'RATE_LIMITED'
      : res.status === 401 || res.status === 403
        ? 'PROVIDER_AUTH'
        : res.status === 413 || res.status === 415
          ? 'INPUT_REJECTED'
          : 'PROVIDER_UNAVAILABLE');
  const retryAfter = Number(res.headers.get('retry-after'));
  return new TranscriptionProviderError(
    category,
    `${what}: HTTP ${res.status}${code ? ` ${code}` : ''}`,
    code,
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
  );
}

export const networkError = (what: string, cause: unknown): TranscriptionProviderError =>
  new TranscriptionProviderError('PROVIDER_UNAVAILABLE', `${what}: ${cause instanceof Error ? cause.message : String(cause)}`);

/** Job `FAILED` + errorCode → what BusCore does with it. */
export function remoteFailure(errorCode: string | null | undefined): RemoteFailure {
  switch (errorCode) {
    case 'INVALID_MEDIA':
      return 'INPUT_REJECTED';
    case 'CANCELLED':
      return 'PROVIDER_CANCELLED';
    case 'QUOTA_EXCEEDED':
      return 'PROVIDER_QUOTA';
    default:
      return 'PROVIDER_JOB_FAILED';
  }
}
