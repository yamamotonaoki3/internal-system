import { useLeaveConfirmation } from "./useLeaveConfirmation";
import { useLeaveGuard } from "./useLeaveGuard";

type Options = {
  isDirty: boolean;
  onDiscard: () => void;
  focus: () => void;
  onClose: () => void;
  busy?: boolean;
};

export function useGuardedClose({
  isDirty,
  onDiscard,
  focus,
  onClose,
  busy = false,
}: Options): { requestClose: () => Promise<void>; release: () => void } {
  const { release } = useLeaveGuard({ isDirty, onDiscard, focus });
  const confirmation = useLeaveConfirmation();

  async function requestClose() {
    if (busy) return;
    if (
      isDirty &&
      confirmation &&
      !(await confirmation.confirmLeave({ focus }))
    )
      return;
    onClose();
  }

  return { requestClose, release };
}
