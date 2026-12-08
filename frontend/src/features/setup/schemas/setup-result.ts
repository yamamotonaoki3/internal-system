import { z } from "zod";

const setupRegisteredSchema = z.object({
  user: z.object({ loginId: z.string().min(1) }),
  initialPassword: z.string().min(1),
});

export function readSetupRegistered(
  value: unknown,
): { loginId: string; initialPassword: string } | null {
  const result = setupRegisteredSchema.safeParse(value);
  if (!result.success) return null;
  return {
    loginId: result.data.user.loginId,
    initialPassword: result.data.initialPassword,
  };
}
