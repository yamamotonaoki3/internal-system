import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { useLocation } from "react-router";
import { z } from "zod";
import {
  EMERGENCY_DELETION_STATUSES,
  type EmergencyDeletionStatus,
} from "../../../shared/announcement-rules";
import { Alert } from "../components/Alert";
import { Button } from "../components/Button";
import { SelectField } from "../components/SelectField";
import { authKeys, useSession, type SessionInfo } from "../features/auth";
import {
  canReviewEmergencyDeletions,
  DecisionNotice,
  discardEmergencyDeletionPage,
  emergencyDeletionKeys,
  EmergencyDeletionList,
  emergencyDeletionStatusLabels,
  RejectReasonDialog,
  subscribeToEmergencyDeletionDecisions,
  useDecideEmergencyDeletion,
  type DecisionFeedback,
  type EmergencyDeletionDecisionTarget,
  type EmergencyDeletionItemData,
} from "../features/emergency-deletions";

const statusSchema = z.enum(EMERGENCY_DELETION_STATUSES);
const lostAccess =
  "緊急削除の申請を決裁する権限がありません。自分の申請の一覧を表示します";
const checking = "結果を確かめられませんでした。一覧を読み込み直しています";

export function EmergencyDeletionRequestsPage() {
  const { data: session } = useSession();
  const location = useLocation();
  if (session === undefined) return <p role="status">読み込み中です</p>;
  const params = new URLSearchParams(location.search);
  const status = statusSchema.safeParse(params.get("status"));
  return (
    <EmergencyDeletionRequests
      key={`${session.user.id}:${location.key}`}
      userId={session.user.id}
      initialStatus={status.success ? status.data : "pending"}
      personal={params.get("view") === "mine"}
      mayReview={canReviewEmergencyDeletions(session)}
    />
  );
}

function EmergencyDeletionRequests({
  userId,
  initialStatus,
  personal,
  mayReview,
}: {
  userId: string;
  initialStatus: EmergencyDeletionStatus;
  personal: boolean;
  mayReview: boolean;
}) {
  const client = useQueryClient();
  const { submit, pending, abort } = useDecideEmergencyDeletion();
  const instance = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const focusAfterClose = useRef<HTMLButtonElement | null>(null);
  const revoked = useRef(false);
  const [fellBack, setFellBack] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [position, setPosition] = useState({
    openId: 0,
    cursor: null as string | null,
    status: initialStatus,
  });
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<DecisionFeedback>();
  const [rejection, setRejection] =
    useState<EmergencyDeletionDecisionTarget | null>(null);
  const [dialogNotice, setDialogNotice] = useState<string>();
  const [fieldError, setFieldError] = useState<string>();
  const scope = mayReview && !personal && !fellBack ? "review" : "mine";
  const pageKey = useMemo(
    () =>
      emergencyDeletionKeys.page(
        userId,
        scope,
        position.status,
        `${instance}:${position.openId}`,
        position.cursor,
      ),
    [instance, position, scope, userId],
  );
  const activePageKey = useRef<typeof pageKey | null>(null);

  useLayoutEffect(() => {
    activePageKey.current = pageKey;
    return () => {
      activePageKey.current = null;
    };
  }, [pageKey]);

  const reopen = useCallback(
    (cursor: string | null, status?: EmergencyDeletionStatus) => {
      // 決裁の送信後に操作していても、その時点の画面のページを破棄する。
      const previous = activePageKey.current;
      activePageKey.current = null;
      if (previous !== null) discardEmergencyDeletionPage(client, previous);
      setPosition((current) => ({
        cursor,
        status: status ?? current.status,
        openId: current.openId + 1,
      }));
      setLoadFailed(false);
    },
    [client],
  );

  const fallBack = useCallback(() => {
    if (revoked.current) return;
    revoked.current = true;
    abort();
    setRejection(null);
    setFieldError(undefined);
    setDialogNotice(undefined);
    trigger.current = null;
    focusAfterClose.current = null;
    reopen(null);
    setFellBack(true);
    setNotice({ kind: "forbidden", text: lostAccess });
  }, [abort, reopen]);

  useLayoutEffect(
    () => subscribeToEmergencyDeletionDecisions(client, () => reopen(null)),
    [client, reopen],
  );

  useLayoutEffect(() => {
    if (scope !== "review") return;
    const cache = client.getQueryCache();
    return cache.subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.query !== cache.find({ queryKey: authKeys.session, exact: true })
      )
        return;
      const session = client.getQueryData<SessionInfo>(authKeys.session);
      if (session?.user.id === userId && !canReviewEmergencyDeletions(session))
        fallBack();
    });
  }, [client, fallBack, scope, userId]);

  useLayoutEffect(() => {
    if (fellBack) heading.current?.focus();
  }, [fellBack]);

  useLayoutEffect(() => {
    const target = focusAfterClose.current;
    focusAfterClose.current = null;
    // モーダルの外へのフォーカスは、ダイアログが DOM から外れた後に移す。
    if (target?.isConnected) target.focus();
  }, [focusRequest]);

  const onReadError = useCallback(
    (failure: "forbidden" | "error") => {
      if (scope === "review" && failure === "forbidden") {
        fallBack();
        return;
      }
      setPosition((current) =>
        current.cursor === null ? current : { ...current, cursor: null },
      );
      setLoadFailed(true);
      setNotice((current) =>
        current?.kind === "checking"
          ? {
              kind: "checkFailed",
              text: "一覧も読み込めませんでした。『もう一度読み込む』で確かめてください",
            }
          : current,
      );
    },
    [fallBack, scope],
  );

  const onPageReady = useCallback(() => {
    setNotice((current) =>
      current?.kind === "checking"
        ? {
            kind: "checked",
            text: "一覧を読み込み直しました。この申請の状態を一覧で確かめてください",
          }
        : current,
    );
  }, []);

  function closeRejection() {
    trigger.current = null;
    setRejection(null);
    setFieldError(undefined);
    setDialogNotice(undefined);
  }

  function restoreFocus(target: HTMLButtonElement | null) {
    if (target?.isConnected !== true) return;
    focusAfterClose.current = target;
    setFocusRequest((current) => current + 1);
  }

  async function decide(
    action: "approve" | "reject",
    target: EmergencyDeletionDecisionTarget,
    origin: HTMLButtonElement | null,
    reason?: string | null,
  ) {
    if (pending || revoked.current || scope !== "review") return;
    const result = await submit(action, target, reason);
    if (revoked.current) return;
    switch (result.kind) {
      case "notSent":
        restoreFocus(origin);
        return;
      case "forbidden":
        fallBack();
        return;
      case "field":
        setFieldError(result.message);
        return;
      case "reauth":
      case "error":
        if (action === "reject") setDialogNotice(result.message);
        else setNotice({ kind: "error", text: result.message });
        return;
      case "success":
        closeRejection();
        setNotice({
          kind: "success",
          text: action === "approve" ? "承認しました" : "却下しました",
        });
        return;
      case "refreshError":
        setNotice({ kind: "error", text: result.message });
        break;
      case "unknown":
        setNotice({ kind: "checking", text: checking });
        break;
    }
    closeRejection();
    reopen(null);
  }

  function onDecide(
    action: "approve" | "reject",
    item: EmergencyDeletionItemData,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    if (pending || scope !== "review" || revoked.current) return;
    const target = {
      id: item.id,
      messageId: item.message.id,
      roomId: item.message.channelId,
      parentMessageId: item.message.parentMessageId,
    };
    if (action === "approve") void decide(action, target, event.currentTarget);
    else {
      trigger.current = event.currentTarget;
      setRejection(target);
    }
  }

  return (
    <section aria-labelledby={`${instance}-heading`} className="p-4 md:p-6">
      <h1
        id={`${instance}-heading`}
        ref={heading}
        tabIndex={-1}
        className="mb-4 text-2xl font-bold"
      >
        {scope === "review" ? "緊急削除の申請" : "自分の緊急削除の申請"}
      </h1>
      <div className="max-w-xs">
        <SelectField
          label="状態"
          value={position.status}
          onChange={(event) => {
            setNotice(undefined);
            reopen(null, statusSchema.parse(event.target.value));
          }}
        >
          {EMERGENCY_DELETION_STATUSES.map((status) => (
            <option key={status} value={status}>
              {emergencyDeletionStatusLabels[status]}
            </option>
          ))}
        </SelectField>
      </div>
      {notice !== undefined && <DecisionNotice notice={notice} />}
      {loadFailed ? (
        <Alert tone="error" role="alert">
          <p>申請の一覧を読み込めませんでした</p>
          <Button
            variant="secondary"
            onClick={() => {
              if (notice?.kind === "checkFailed")
                setNotice({ kind: "checking", text: checking });
              reopen(null);
            }}
          >
            もう一度読み込む
          </Button>
        </Alert>
      ) : (
        <EmergencyDeletionList
          key={pageKey.join(":")}
          pageKey={pageKey}
          cursor={position.cursor}
          mayReview={mayReview}
          pending={pending}
          onError={onReadError}
          onReady={onPageReady}
          onDecide={onDecide}
          onNavigate={reopen}
        />
      )}
      {scope === "review" && rejection !== null && (
        <RejectReasonDialog
          pending={pending}
          fieldError={fieldError}
          notice={dialogNotice}
          onChange={() => {
            setFieldError(undefined);
            setDialogNotice(undefined);
          }}
          onSubmit={(reason, origin) => {
            setDialogNotice(undefined);
            setFieldError(undefined);
            void decide("reject", rejection, origin, reason);
          }}
          onClose={() => {
            const origin = trigger.current;
            closeRejection();
            restoreFocus(origin);
          }}
        />
      )}
    </section>
  );
}
