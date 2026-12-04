import { Button } from "../../../components/Button";
import type { Registration } from "../api/personal-space-api";
import { describeError, isApiError } from "../describe-error";
import { useRegisterPersonalItem } from "../hooks/useRegisterPersonalItem";

export function RegisterToPersonalSpaceButton({
  targetType,
  targetId,
  targetLabel,
}: Registration & { targetLabel: string }) {
  const register = useRegisterPersonalItem();
  const error = register.error;
  return (
    <div className="min-w-0">
      <Button
        variant="secondary"
        aria-label={`${targetLabel}を整理スペースに登録`}
        disabled={register.isPending}
        onClick={() => register.mutate({ targetType, targetId })}
      >
        整理スペースに登録
      </Button>
      {register.isSuccess && (
        <p className="mt-1 text-sm" role="status">
          {register.data.alreadyRegistered ? "登録済みです" : "登録しました"}
        </p>
      )}
      {register.isError && (
        <p className="mt-1 text-sm text-danger" role="alert">
          {isApiError(error) && error.code === "NOT_FOUND"
            ? "登録できません（見つからないか、閲覧できません）"
            : describeError(error)}
        </p>
      )}
    </div>
  );
}
