import { HttpException } from '@nestjs/common';

/** An HTTP error with a stable machine-readable `code` (rendered as RFC 9457 problem+json). */
export class ProblemException extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    title: string,
  ) {
    super(title, status);
  }
}
