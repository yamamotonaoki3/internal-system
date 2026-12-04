import { Alert } from "../../components/Alert";

export function StatusRefreshNotice() {
  return (
    <Alert tone="warning" role="status">
      最新の状態を取得できませんでした。自動で取り直します
    </Alert>
  );
}
