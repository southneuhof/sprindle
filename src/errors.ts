import { z } from 'zod'

export const errorEnvelopeSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
  issues: z.array(z.object({
    path: z.array(z.union([z.string(), z.number()])),
    message: z.string(),
    code: z.string().optional(),
  })).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
})

export type ErrorIssue = NonNullable<z.output<typeof errorEnvelopeSchema>['issues']>[number]
type HttpErrorOptions = Omit<z.output<typeof errorEnvelopeSchema>, 'error'> & { cause?: unknown }

export class HttpError extends Error {
  readonly issues?: ErrorIssue[]
  readonly details?: Record<string, unknown>

  constructor(
    readonly status: number,
    readonly code: string,
    { message, issues, details, cause }: HttpErrorOptions = {},
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'HttpError'
    this.issues = issues
    this.details = details
  }
}

export function isHttpError(value: unknown): value is HttpError {
  return value instanceof HttpError
}

export function validationError(messageOrIssues: string | ErrorIssue[]) {
  return new HttpError(400, 'validation_error', typeof messageOrIssues === 'string'
    ? { message: messageOrIssues }
    : { issues: messageOrIssues })
}

export function unauthorized(message?: string) {
  return new HttpError(401, 'unauthorized', { message })
}

export function forbidden(message?: string) {
  return new HttpError(403, 'forbidden', { message })
}

export function notFound(message?: string) {
  return new HttpError(404, 'not_found', { message })
}

export function conflict(message?: string) {
  return new HttpError(409, 'conflict', { message })
}

export function isZodError(error: unknown): error is z.core.$ZodError {
  return error instanceof z.core.$ZodError
}

export function zodErrorIssues(error: z.core.$ZodError): ErrorIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number'),
    message: issue.message,
    code: issue.code,
  }))
}

export function toErrorEnvelope(error: HttpError) {
  return {
    error: error.code,
    ...(error.message ? { message: error.message } : {}),
    ...(error.issues?.length ? { issues: error.issues } : {}),
    ...(error.details ? { details: error.details } : {}),
  }
}
