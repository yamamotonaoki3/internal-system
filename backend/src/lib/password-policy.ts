import {
  isDeniedPassword,
  isPasswordCompositionAllowed,
  type PasswordIdentity,
} from "../../../shared/password-rules";
import { generateInitialPassword } from "./password";

const MAX_GENERATION_ATTEMPTS = 10;

export class PasswordGenerationExhaustedError extends Error {
  constructor() {
    super("パスワードを生成できる回数の上限に達しました");
    this.name = "PasswordGenerationExhaustedError";
  }
}

/** 新しいパスワードにだけ適用する規則。既存パスワードの照合には使わない。 */
export function isPasswordAllowed(
  password: string,
  identity: PasswordIdentity,
): boolean {
  return (
    isPasswordCompositionAllowed(password) &&
    !isDeniedPassword(password, identity)
  );
}

export function generateAllowedPassword(
  identity: PasswordIdentity,
  {
    generate = generateInitialPassword,
    maxAttempts = MAX_GENERATION_ATTEMPTS,
  }: { generate?: () => string; maxAttempts?: number } = {},
): string {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generate();
    if (isPasswordAllowed(candidate, identity)) return candidate;
  }
  throw new PasswordGenerationExhaustedError();
}
