import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ZodError } from "zod";

export type ErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "NOT_SUPPORTED"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown[];

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    details: unknown[] = []
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createRequestId(): string {
  return `req_${crypto.randomBytes(8).toString("hex")}`;
}

export function apiSuccess<T>(
  data: T,
  requestId: string,
  status = 200
): NextResponse {
  return NextResponse.json(
    {
      data,
      meta: {
        requestId,
        timestamp: new Date().toISOString(),
      },
    },
    { status }
  );
}

export function apiError(err: unknown, requestId: string): NextResponse {
  if (err instanceof ApiError) {
    return NextResponse.json(
      {
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          requestId,
        },
      },
      { status: err.status }
    );
  }

  if (err instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          details: err.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
          requestId,
        },
      },
      { status: 422 }
    );
  }

  console.error(`[${requestId}] Unhandled API error:`, err);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        details: [],
        requestId,
      },
    },
    { status: 500 }
  );
}
