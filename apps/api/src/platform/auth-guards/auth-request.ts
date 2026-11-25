import type { Request } from 'express';
import type { Authenticated } from '../../contexts/identity/application';

export type AuthenticatedRequest = Request & { auth?: Authenticated };
