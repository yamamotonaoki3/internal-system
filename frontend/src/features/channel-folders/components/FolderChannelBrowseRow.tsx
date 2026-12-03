import { Link } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useJoinChannel } from "../../channels";
import type { FolderChannel } from "../api/channel-folder-api";
import { describeError } from "../describe-error";

export function FolderChannelBrowseRow({
  channel,
}: {
  channel: FolderChannel;
}) {
  const join = useJoinChannel();
  const joined = channel.joined || join.isSuccess;
  return (
    <li className="border-t border-border-strong p-3">
      <Link
        to={`/channels/${channel.id}`}
        className="font-bold text-primary underline"
      >
        {channel.name}
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {channel.visibility === "private" && (
          <span className="text-sm text-text-muted">非公開</span>
        )}
        {joined ? (
          <span className="text-sm">参加済み</span>
        ) : (
          channel.visibility === "public" && (
            <Button
              variant="secondary"
              disabled={join.isPending}
              aria-label={`${channel.name}に参加する`}
              onClick={() => join.mutate(channel.id)}
            >
              参加する
            </Button>
          )
        )}
      </div>
      {join.isError && (
        <div className="mt-2">
          <Alert tone="error" role="alert">
            {describeError(join.error)}
          </Alert>
        </div>
      )}
    </li>
  );
}
