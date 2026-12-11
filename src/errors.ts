import { z } from 'zod'

export type ErrorIssue = { field?: string; message: string }

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly issues?: ErrorIssue[],
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

export function isHttpError(value: unknown): value is HttpError {
  return value instanceof HttpError
}

export function validationError(messageOrIssues: string | ErrorIssue[]) {
  return typeof messageOrIssues === 'string'
    ? new HttpError(400, 'validation_error', messageOrIssues)
    : new HttpError(400, 'validation_error', undefined, messageOrIssues)
}

export function unauthorized(message?: string) {
  return new HttpError(401, 'unauthorized', message)
}

export function forbidden(message?: string) {
  return new HttpError(403, 'forbidden', message)
}

export function notFound(message?: string) {
  return new HttpError(404, 'not_found', message)
}

type ZodIssues = { issues: Array<{ path?: readonly PropertyKey[]; message: string }> }

export function isZodError(error: unknown): error is ZodIssues {
  return error instanceof z.core.$ZodError
}

export function zodErrorIssues(error: ZodIssues): ErrorIssue[] {
  return error.issues.map(({ path, message }) => {
    const field = path?.map(String).join('.')
    return field ? { field, message } : { message }
  })
}

export function toErrorEnvelope(error: HttpError) {
  return {
    error: error.code,
    ...(error.message ? { message: error.message } : {}),
    ...(error.issues?.length ? { issues: error.issues } : {}),
  }
}
