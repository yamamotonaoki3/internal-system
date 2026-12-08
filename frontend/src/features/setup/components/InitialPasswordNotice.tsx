// 登録の成功直後に、社員IDと初期パスワードを一度だけ文字で示す。
// 初期パスワードの保持と消去は、表示を管理する呼び出し側が行う。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../../components/Button";

type InitialPasswordNoticeProps = {
  loginId: string;
  initialPassword: string | null;
  onProceed: () => void;
  heading?: string;
  // 進むボタンの文言。省略すると、初回セットアップの「ログイン画面へ進む」
  proceedLabel?: string;
  secondaryAction?: { label: string; onClick: () => void };
};

function selectPassword(element: HTMLElement): boolean {
  const selection = window.getSelection();
  if (selection === null) return false;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
  return !selection.isCollapsed;
}

export function InitialPasswordNotice({
  loginId,
  initialPassword,
  onProceed,
  heading = "登録が完了しました",
  proceedLabel = "ログイン画面へ進む",
  secondaryAction,
}: InitialPasswordNoticeProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const passwordRef = useRef<HTMLElement>(null);
  const copyVersion = useRef(0);
  const [copyStatus, setCopyStatus] = useState<
    "copied" | "selected" | "manual" | null
  >(null);

  // 表示が切り替わったことを、キーボード・読み上げの利用者に伝える
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useLayoutEffect(
    () => () => {
      // 表示を離れた後に届いた結果は、別の画面の通知や選択に使わない。
      copyVersion.current += 1;
    },
    [loginId, initialPassword],
  );

  async function copyPassword() {
    const passwordElement = passwordRef.current;
    if (initialPassword === null || passwordElement === null) return;
    const version = ++copyVersion.current;
    setCopyStatus(null);

    const showCopyFallback = () => {
      setCopyStatus(selectPassword(passwordElement) ? "selected" : "manual");
    };

    if (navigator.clipboard === undefined) {
      showCopyFallback();
      return;
    }
    try {
      await navigator.clipboard.writeText(initialPassword);
    } catch {
      if (version === copyVersion.current) showCopyFallback();
      return;
    }
    if (version === copyVersion.current) setCopyStatus("copied");
  }

  return (
    <section aria-labelledby="initial-password-heading">
      <h2
        id="initial-password-heading"
        ref={headingRef}
        tabIndex={-1}
        className="mb-3 text-lg font-bold"
      >
        {heading}
      </h2>
      <dl className="mb-4">
        <dt className="text-xs text-text-muted">社員ID</dt>
        <dd className="mb-3">
          <code className="font-mono break-all">{loginId}</code>
        </dd>
        {initialPassword !== null && (
          <>
            <dt className="text-xs text-text-muted">初期パスワード</dt>
            <dd className="mb-3">
              <code ref={passwordRef} className="font-mono break-all">
                {initialPassword}
              </code>
            </dd>
          </>
        )}
      </dl>
      {initialPassword !== null ? (
        <>
          <Button variant="secondary" onClick={() => void copyPassword()}>
            初期パスワードをコピー
          </Button>
          {copyStatus === "copied" && (
            <p role="status" className="mt-2">
              コピーしました。
            </p>
          )}
          {(copyStatus === "selected" || copyStatus === "manual") && (
            <p role="alert" className="mt-2 text-danger">
              コピーできませんでした。
              {copyStatus === "selected"
                ? "選択した文字を Ctrl+C でコピーしてください。"
                : "初期パスワードの文字を手動で選んでください。選んだ文字は Ctrl+C でコピーできます。"}
            </p>
          )}
          <p className="mt-2 mb-4 text-sm text-text-muted">
            コピーした初期パスワードは、クリップボードの履歴や同期先に残ることがあります。
          </p>
          <p className="mb-4">
            初期パスワードは、この画面で一度だけ表示します。別の連絡手段で本人へ伝え、初回ログインで変更してください。表示前に失ったときは、全体管理者が再発行します。
          </p>
        </>
      ) : (
        <p className="mb-4">
          画面を離れたため、この画面では初期パスワードを表示しません。本人へ伝えていない場合は、全体管理者が再発行します。
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {secondaryAction && (
          <Button variant="secondary" onClick={secondaryAction.onClick}>
            {secondaryAction.label}
          </Button>
        )}
        <Button onClick={onProceed}>{proceedLabel}</Button>
      </div>
    </section>
  );
}
