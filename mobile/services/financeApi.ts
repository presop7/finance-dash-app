import { api } from "./api";

// ---- Wire types (mirror backend Pydantic schemas, snake_case) ----

export type ApiCategoryType = "income" | "expense";

export type ApiCategory = {
  id: string;
  user_id: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  type: ApiCategoryType;
};
export type ApiCategoryCreate = {
  name: string;
  icon?: string | null;
  color?: string | null;
  type: ApiCategoryType;
};
export type ApiCategoryUpdate = Partial<ApiCategoryCreate>;

export type ApiFundCategory = {
  id: string;
  user_id: string;
  name: string;
  currency: string;
  icon: string | null;
  color: string | null;
  created_at: string;
};
export type ApiFundCategoryCreate = {
  name: string;
  currency: string;
  icon?: string | null;
  color?: string | null;
};
export type ApiFundCategoryUpdate = Partial<ApiFundCategoryCreate>;

export type ApiTransaction = {
  id: string;
  title: string;
  fund_category_id: string;
  category_id: string;
  amount: string;
  currency: string;
  type: "income" | "expense";
  note: string | null;
  occurred_at: string;
  created_at: string;
  client_generated_id: string;
  goal_id?: string | null;
  created_by?: string | null;
  updated_by?: string | null;
  needs_review?: boolean;
};
export type ApiTransactionCreate = {
  title: string;
  fund_category_id: string;
  category_id: string;
  amount: number;
  currency: string;
  type: "income" | "expense";
  note?: string | null;
  occurred_at: string;
  client_generated_id: string;
  goal_id?: string | null;
};
export type ApiTransactionUpdate = Partial<Omit<ApiTransactionCreate, "client_generated_id">>;

export type ApiGoalAllocation = { id: string; fund_category_id: string; amount: string; occurred_at: string };
export type ApiGoal = {
  id: string;
  name: string;
  target: string;
  icon: string | null;
  color: string | null;
  created_at: string;
  allocations: ApiGoalAllocation[];
};
export type ApiGoalFields = { name: string; target: number; icon?: string | null; color?: string | null };

export type ApiTransactionBulkFailure = { index: number; detail: string };
export type ApiTransactionBulkResult = {
  created: ApiTransaction[];
  skipped_duplicates: number;
  failed: ApiTransactionBulkFailure[];
};

export type ApiUser = {
  id: string;
  auth_provider_id: string;
  email: string;
  display_name: string;
  created_at: string;
  currency: string;
  hide_balance: boolean;
  time_format: "12h" | "24h";
  date_format: "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD" | "D MMM YYYY";
  trial_ends_at?: string | null;
  premium_until?: string | null;
  dev_access?: boolean;
  dev_access_requested_at?: string | null;
  offer_state?: Record<string, unknown> | null;
  premium_source?: "google" | "apple" | "paddle" | null;
  billing_issue?: "google" | "apple" | "paddle" | null;
  sandbox_tester?: boolean;
};
export type ApiTransactionChanges = { transactions: ApiTransaction[]; deleted_ids: string[]; server_time: string };
export type ApiUserSettingsUpdate = Partial<
  Pick<ApiUser, "currency" | "hide_balance" | "time_format" | "date_format" | "offer_state">
>;

export type ApiBook = {
  id: string;
  name: string;
  color: string | null;
  currency: string;
  is_personal: boolean;
  role: "owner" | "editor";
  owner_name: string;
  member_count: number;
  max_members: number; // people a book can hold
  can_invite: boolean; // the signed-in user may invite (owner, or allowed by the owner)
  read_only: boolean;
  joined_at: string;
};
export type ApiBookList = { books: ApiBook[]; limit: number };
export type ApiBookMember = {
  user_id: string;
  display_name: string;
  email: string;
  role: "owner" | "editor";
  can_invite: boolean;
  joined_at: string;
};
export type ApiInvite = { id: string; email: string | null; expires_at: string }; // null: anyone with the link

// A 409 delete-conflict body from the backend's delete-with-reassign flow.
export type DeleteConflictDetail = {
  message: string;
  transaction_count: number;
};

// ---- Client functions ----

export const financeApi = {
  getMe: () => api.get<ApiUser>("/auth/me"),
  requestDevAccess: () => api.post<ApiUser>("/auth/me/request-dev-access", {}),
  deleteAccount: () => api.delete<void>("/auth/me"),
  // Premium bought in the app: the server checks it with the store.
  verifyGooglePurchase: (purchaseToken: string, productId: string) =>
    api.post<ApiUser>("/billing/google/verify", { purchase_token: purchaseToken, product_id: productId }),
  verifyApplePurchase: (signedTransaction: string) =>
    api.post<ApiUser>("/billing/apple/verify", { signed_transaction: signedTransaction }),
  paddlePortal: () => api.post<{ url: string }>("/billing/paddle/portal", {}),
  // Monthly -> yearly on Paddle: GET = what it costs now, POST = do it.
  paddleSwitchQuote: () =>
    api.get<{ amount: string | null; currency: string | null; ends_at: string | null }>("/billing/paddle/switch"),
  paddleSwitch: () => api.post<ApiUser>("/billing/paddle/switch", {}),
  updateSettings: (body: ApiUserSettingsUpdate) => api.patch<ApiUser>("/auth/me", body),
  convertCurrency: (body: { from_currency: string; to_currency: string; rate: number }) =>
    api.post<ApiUser>("/auth/me/convert-currency", body),

  listCategories: () => api.get<ApiCategory[]>("/categories"),
  createCategory: (body: ApiCategoryCreate) => api.post<ApiCategory>("/categories", body),
  updateCategory: (id: string, body: ApiCategoryUpdate) =>
    api.patch<ApiCategory>(`/categories/${id}`, body),
  deleteCategory: (id: string, confirm = false) =>
    api.delete<void>(`/categories/${id}${confirm ? "?confirm=true" : ""}`),

  listFundCategories: () => api.get<ApiFundCategory[]>("/fund_categories"),
  createFundCategory: (body: ApiFundCategoryCreate) =>
    api.post<ApiFundCategory>("/fund_categories", body),
  updateFundCategory: (id: string, body: ApiFundCategoryUpdate) =>
    api.patch<ApiFundCategory>(`/fund_categories/${id}`, body),
  deleteFundCategory: (id: string, confirm = false) =>
    api.delete<void>(`/fund_categories/${id}${confirm ? "?confirm=true" : ""}`),

  listTransactions: () => api.get<ApiTransaction[]>("/transactions"),
  // Added/edited after `since` and ids deleted after it (since the epoch: all).
  listTransactionChanges: (since: string) =>
    api.get<ApiTransactionChanges>(`/transactions/changes?since=${encodeURIComponent(since)}`),
  createTransaction: (body: ApiTransactionCreate) =>
    api.post<ApiTransaction>("/transactions", body),
  bulkCreateTransactions: (transactions: ApiTransactionCreate[]) =>
    api.post<ApiTransactionBulkResult>("/transactions/bulk", { transactions }),
  updateTransaction: (id: string, body: ApiTransactionUpdate) =>
    api.patch<ApiTransaction>(`/transactions/${id}`, body),
  deleteTransaction: (id: string) => api.delete<void>(`/transactions/${id}`),

  listGoals: () => api.get<ApiGoal[]>("/goals"),
  createGoal: (body: ApiGoalFields) => api.post<ApiGoal>("/goals", body),
  updateGoal: (id: string, body: Partial<ApiGoalFields>) => api.patch<ApiGoal>(`/goals/${id}`, body),
  deleteGoal: (id: string) => api.delete<void>(`/goals/${id}`),
  addGoalAllocation: (goalId: string, body: { fund_category_id: string; amount: number }) =>
    api.post<ApiGoalAllocation>(`/goals/${goalId}/allocations`, body),
  deleteGoalAllocation: (goalId: string, allocationId: string) =>
    api.delete<void>(`/goals/${goalId}/allocations/${allocationId}`),

  // Books (the open one is sent with every request, see api.ts)
  listBooks: () => api.get<ApiBookList>("/books"),
  createBook: (body: { name: string; color: string | null; currency: string }) => api.post<ApiBook>("/books", body),
  updateBook: (id: string, body: { name?: string; color?: string | null; currency?: string }) =>
    api.patch<ApiBook>(`/books/${id}`, body),
  deleteBook: (id: string) => api.delete<void>(`/books/${id}`),
  convertBookCurrency: (id: string, body: { from_currency: string; to_currency: string; rate: number }) =>
    api.post<ApiBook>(`/books/${id}/convert-currency`, body),
  listBookMembers: (id: string) => api.get<ApiBookMember[]>(`/books/${id}/members`),
  removeBookMember: (id: string, userId: string) => api.delete<void>(`/books/${id}/members/${userId}`),
  updateBookMember: (id: string, userId: string, body: { can_invite: boolean }) =>
    api.patch<ApiBookMember>(`/books/${id}/members/${userId}`, body),
  leaveBook: (id: string) => api.post<void>(`/books/${id}/leave`, {}),
  createInvite: (id: string, email: string | null) =>
    api.post<ApiInvite & { token: string }>(`/books/${id}/invites`, { email }),
  listInvites: (id: string) => api.get<ApiInvite[]>(`/books/${id}/invites`),
  cancelInvite: (id: string, inviteId: string) => api.delete<void>(`/books/${id}/invites/${inviteId}`),
  joinBook: (token: string) => api.post<ApiBook>("/books/join", { token }),

  // Multipart: title/description/app_info as fields, each picture as an
  // `attachments` part. The backend emails it to the developer.
  sendFeedback: (form: FormData) => api.postForm<void>("/feedback", form),
};
