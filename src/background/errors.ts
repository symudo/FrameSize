import type { BackgroundErrorCode } from '../shared/types';

export class BackgroundError extends Error {
  readonly code: BackgroundErrorCode;

  constructor(code: BackgroundErrorCode, message: string) {
    super(message);
    this.name = 'BackgroundError';
    this.code = code;
  }
}
