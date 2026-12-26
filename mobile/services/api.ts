import { supabase } from "./supabase";

export const API_URL = process.env.EXPO_PUBLIC_API_URL!;

// Every request carries the bearer token — never let a release build send it
// over cleartext HTTP, where anyone on the network could read and replay it.
if (!__DEV__ && !API_URL.startsWith("https://")) {
  throw new Error("EXPO_PUBLIC_API_URL must use https:// in release builds");
}

// The backend sleeps when idle (free hosting) and takes up to a minute to
// wake. Called at app start so it's already warming up while the user signs
// in, instead of the wait starting only after they do. Fire and forget.
export function wakeBackend(): void {
  fetch(`${API_URL}/health`).catch(() => {});
}

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

// Which book a request works in (X-Book-Id; none = Personal). Normally the
// open book; a queued change is sent with the book it was made in (inBook).
// Read synchronously when the request starts, so a book switch while it's
// in flight can't change it.
let activeBook: () => string | null = () => null;
let bookScope: string | null | undefined;
export function setActiveBookGetter(get: () => string | null): void {
  activeBook = get;
}
export function inBook<T>(bookId: string | null, call: () => Promise<T>): Promise<T> {
  const previous = bookScope;
  bookScope = bookId;
  try {
    return call();
  } finally {
    bookScope = previous;
  }
}

// The book a request started right now goes to.
export const requestBook = (): string | null => (bookScope !== undefined ? bookScope : activeBook());

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const book = requestBook();
  // A FormData body needs its Content-Type left unset so fetch can add the
  // multipart boundary itself — forcing application/json would break it.
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) {
    throw new ApiError(401, "Not signed in");
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      Authorization: `Bearer ${session.access_token}`,
      ...(book ? { "X-Book-Id": book } : {}),
      ...options.headers,
    },
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    // statusText is empty over HTTP/2, so the status code is the last resort.
    const message =
      (typeof detail === "string" ? detail : detail?.message) ||
      response.statusText ||
      `Request failed (${response.status})`;
    throw new ApiError(response.status, message, body);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path),
  post: <T>(path: string, body: unknown) =>
    apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown) =>
    apiFetch<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) =>
    apiFetch<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  delete: <T>(path: string) => apiFetch<T>(path, { method: "DELETE" }),
  postForm: <T>(path: string, body: FormData) => apiFetch<T>(path, { method: "POST", body }),
};
