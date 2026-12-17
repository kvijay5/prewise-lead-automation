import { NextResponse } from "next/server";
import { z } from "zod";

export function jsonError(
  status: number,
  error: string,
  details?: unknown,
): NextResponse {
  return NextResponse.json(
    details !== undefined ? { error, details } : { error },
    { status },
  );
}

export async function readJsonBody(
  req: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonError(400, "Invalid JSON request body"),
    };
  }
}

export async function parseJsonBody<TSchema extends z.ZodType>(
  req: Request,
  schema: TSchema,
): Promise<
  | { ok: true; data: z.infer<TSchema> }
  | { ok: false; response: NextResponse }
> {
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw;

  const parsed = schema.safeParse(raw.data);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonError(
        400,
        "Request validation failed",
        z.flattenError(parsed.error),
      ),
    };
  }

  return { ok: true, data: parsed.data };
}
