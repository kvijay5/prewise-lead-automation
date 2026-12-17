import { z } from "zod";

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const envBoolean = (defaultValue: boolean) =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(["true", "false", "1", "0"])
      .optional()
      .transform((value) => {
        if (value === undefined) return defaultValue;
        return value === "true" || value === "1";
      }),
  );

const envInt = (defaultValue: number, schema = z.number().int()) =>
  z.preprocess(emptyToUndefined, z.coerce.number().pipe(schema).default(defaultValue));

const envFloat = (defaultValue: number, schema = z.number()) =>
  z.preprocess(emptyToUndefined, z.coerce.number().pipe(schema).default(defaultValue));

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z.string().trim().min(1, "DATABASE_URL is required"),
  DIRECT_URL: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),

  GEMINI_API_KEY: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  GEMINI_PRIMARY_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().trim().default("gemini-4-hydrogen"),
  ),
  GEMINI_FALLBACK_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().trim().default("gemini-3.5-flash-lite"),
  ),
  PROMPT_VERSION: z.preprocess(emptyToUndefined, z.string().trim().default("v2")),
  LLM_MODE: z.preprocess(
    emptyToUndefined,
    z.enum(["live", "mock", "simulated"]).default("live"),
  ),
  LLM_TIMEOUT_MS: envInt(15000, z.number().int().positive()),

  DELIVERY_MODE: z.preprocess(
    emptyToUndefined,
    z.enum(["live", "simulated"]).default("simulated"),
  ),
  SMTP_HOST: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  SMTP_PORT: envInt(587, z.number().int().min(1).max(65535)),
  SMTP_SECURE: envBoolean(false),
  SMTP_USER: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  SMTP_PASS: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  SMTP_FROM: z.preprocess(
    emptyToUndefined,
    z.string().trim().default("Prewise <noreply@prewise.example>"),
  ),

  BOOKING_MEET_LINK: z.preprocess(emptyToUndefined, z.url().optional()),
  BOOKING_TEAMS_LINK: z.preprocess(emptyToUndefined, z.url().optional()),
  BOOKING_SLOTS: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .default("Tue 10:00 AM,Wed 2:00 PM,Thu 4:00 PM")
      .transform((raw) =>
        raw
          .split(",")
          .map((slot) => slot.trim())
          .filter(Boolean),
      ),
  ),

  CONFIDENCE_HANDOVER_THRESHOLD: envFloat(
    0.65,
    z.number().min(0).max(1),
  ),
  MAX_AUTO_MESSAGES_PER_LEAD: envInt(2, z.number().int().min(0)),
});

export type AppConfig = z.infer<typeof envSchema>;

let cachedConfig: AppConfig | null = null;

export function parseConfig(
  rawEnv: Record<string, string | undefined> = process.env,
): AppConfig {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const flattened = z.flattenError(result.error);
    const details = Object.entries(flattened.fieldErrors)
      .map(([key, messages]) => `${key}: ${(messages ?? []).join(", ")}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return result.data;
}

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = parseConfig(process.env);
  }
  return cachedConfig;
}

export function resetConfigCache(): void {
  cachedConfig = null;
}
