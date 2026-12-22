// Keep short-lived admin Step-up token strictly in JS memory (paired with HttpOnly SameSite=Strict cookie on /api/v1/admin).
let inMemoryAdminToken: string | null = null;

export function getInMemoryAdminToken(): string | null {
  return inMemoryAdminToken;
}

export function setInMemoryAdminToken(token: string | null): void {
  inMemoryAdminToken = token;
}

export function clearInMemoryAdminToken(): void {
  inMemoryAdminToken = null;
}
