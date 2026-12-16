import { AppError } from "@veyora/utils";

export type ProviderErrorCategory =
  | "PROVIDER_TIMEOUT"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "AUTHENTICATION_ERROR"
  | "INVALID_REQUEST"
  | "UNKNOWN";

export interface ClassifiedProviderError {
  category: ProviderErrorCategory;
  isRetryable: boolean;
  isAmbiguous: boolean;
  httpStatus: number;
  gatewayStatusCode?: number;
  gatewayErrorCode?: string;
}

const TRANSIENT_NET_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function extractStatusAndCode(err: unknown): {
  statusCode?: number;
  code?: string;
  name?: string;
  message: string;
} {
  if (err instanceof AppError) {
    return {
      statusCode: err.statusCode,
      code: err.code,
      name: err.name,
      message: err.message,
    };
  }
  if (err instanceof Error) {
    const ext = err as Error & {
      statusCode?: number;
      code?: string;
      cause?: { code?: string };
      error?: { code?: string };
    };
    return {
      statusCode: ext.statusCode,
      code: ext.error?.code || ext.code || ext.cause?.code,
      name: ext.name,
      message: ext.message,
    };
  }
  if (typeof err === "object" && err !== null) {
    const obj = err as {
      statusCode?: number;
      code?: string;
      message?: string;
      error?: { code?: string };
    };
    return {
      statusCode: obj.statusCode,
      code: obj.error?.code || obj.code,
      message: obj.message || "Unknown gateway error",
    };
  }
  return { message: "Unknown gateway error" };
}

export function classifyProviderError(err: unknown): ClassifiedProviderError {
  const { statusCode, code, name, message } = extractStatusAndCode(err);
  const upperCode = (code || "").toUpperCase();
  const upperMsg = message.toUpperCase();

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    upperCode === "ETIMEDOUT" ||
    upperCode === "ESOCKETTIMEDOUT" ||
    upperCode.includes("TIMEOUT") ||
    upperMsg.includes("ETIMEDOUT") ||
    upperMsg.includes("TIMED OUT") ||
    upperMsg.includes("TIMEOUT")
  ) {
    return {
      category: "PROVIDER_TIMEOUT",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: 504,
      gatewayStatusCode: statusCode,
      gatewayErrorCode: code,
    };
  }

  if (statusCode === 429) {
    return {
      category: "RATE_LIMITED",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: 429,
      gatewayStatusCode: statusCode,
      gatewayErrorCode: code,
    };
  }

  if (
    TRANSIENT_NET_CODES.has(upperCode) ||
    upperMsg.includes("ECONNRESET") ||
    upperMsg.includes("ECONNREFUSED") ||
    upperMsg.includes("ENOTFOUND") ||
    upperMsg.includes("EAI_AGAIN") ||
    (typeof statusCode === "number" && statusCode >= 500)
  ) {
    return {
      category: "PROVIDER_UNAVAILABLE",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: statusCode === 503 ? 503 : 502,
      gatewayStatusCode: statusCode,
      gatewayErrorCode: code,
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      category: "AUTHENTICATION_ERROR",
      isRetryable: false,
      isAmbiguous: false,
      httpStatus: 502,
      gatewayStatusCode: statusCode,
      gatewayErrorCode: code,
    };
  }

  if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
    return {
      category: "INVALID_REQUEST",
      isRetryable: false,
      isAmbiguous: false,
      httpStatus: 502,
      gatewayStatusCode: statusCode,
      gatewayErrorCode: code,
    };
  }

  return {
    category: "UNKNOWN",
    isRetryable: false,
    isAmbiguous: true,
    httpStatus: 502,
    gatewayStatusCode: statusCode,
    gatewayErrorCode: code,
  };
}

export async function withProviderTimeout<T>(
  operation: Promise<T>,
  timeoutMs = 15_000,
  label = "Razorpay API request"
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function retryIdempotentProviderRead<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? 150);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const classified = classifyProviderError(err);
      if (!classified.isRetryable || attempt >= maxAttempts) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 50);
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}
