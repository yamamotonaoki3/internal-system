import type { QueryClient } from "@tanstack/react-query";
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import type { fetchChangeRequests } from "../api/change-request-api";
import { changeRequestKeys } from "../api/query-keys";

export type ChangeRequestSurface = "room" | `thread:${string}`;
export type Marks = ReadonlyMap<string, readonly ChangeRequestKind[]>;
export type DetailOpen = {
  id: number;
  surface: ChangeRequestSurface;
  messageId: string;
  openedSeq: number;
  kinds: readonly ChangeRequestKind[];
  marksUpdateCount: number;
  key: ReturnType<typeof changeRequestKeys.detailOpen>;
};

type DeletionState = {
  ids: Set<string>;
  stores: Set<ChangeRequestDetailStore>;
};

// 削除の応答を待つ間に部屋を開き直しても、削除の事実は現在の詳細に届く。
const deletionStates = new WeakMap<QueryClient, DeletionState>();

function deletionState(client: QueryClient): DeletionState {
  const current = deletionStates.get(client);
  if (current !== undefined) return current;
  const created: DeletionState = { ids: new Set(), stores: new Set() };
  deletionStates.set(client, created);
  return created;
}

export function confirmChangeRequestTargetDeleted(
  client: QueryClient,
  roomId: string,
  messageId: string,
): void {
  const { ids, stores } = deletionState(client);
  if (ids.has(messageId)) return;
  ids.add(messageId);
  for (const store of stores) store.expireDeletedTarget(roomId, messageId);
}

export class ChangeRequestDetailStore {
  private sequence = 0;
  private lastRoomDenial = 0;
  private nextOpenId = 0;
  private version = 0;
  private roomDenied = false;
  private readonly messageDenials = new Map<string, number>();
  private readonly opens = new Map<number, DetailOpen>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly client: QueryClient,
    private readonly roomId: string,
    private readonly selfId: string | undefined,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): number => this.version;

  trackDeletions(): () => void {
    const { stores } = deletionState(this.client);
    stores.add(this);
    return () => {
      stores.delete(this);
    };
  }

  private publish() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  canOpen(messageId: string): boolean {
    return (
      this.selfId !== undefined &&
      !this.roomDenied &&
      !deletionStates.get(this.client)?.ids.has(messageId)
    );
  }

  current(
    surface: ChangeRequestSurface,
    messageId: string,
  ): DetailOpen | undefined {
    return [...this.opens.values()].find(
      (open) => open.surface === surface && open.messageId === messageId,
    );
  }

  open(
    surface: ChangeRequestSurface,
    messageId: string,
    kinds: readonly ChangeRequestKind[],
  ): void {
    if (!this.canOpen(messageId)) return;
    const marks = this.client.getQueryState<Marks>(
      changeRequestKeys.marks(this.roomId),
    );
    if (
      marks?.status !== "success" ||
      !kinds.every((kind) => marks.data?.get(messageId)?.includes(kind))
    )
      return;
    const previous = this.current(surface, messageId);
    if (previous !== undefined) this.expire(previous.id);
    const id = ++this.nextOpenId;
    this.opens.set(id, {
      id,
      surface,
      messageId,
      openedSeq: this.sequence,
      kinds,
      marksUpdateCount: marks.dataUpdateCount,
      key: changeRequestKeys.detailOpen(this.roomId, messageId, id),
    });
    this.publish();
  }

  isVisible(id: number): boolean {
    const open = this.opens.get(id);
    return (
      open !== undefined &&
      this.lastRoomDenial <= open.openedSeq &&
      (this.messageDenials.get(open.messageId) ?? 0) <= open.openedSeq
    );
  }

  private expire(id: number): boolean {
    const open = this.opens.get(id);
    if (open === undefined) return false;
    this.opens.delete(id);
    this.client.removeQueries({ queryKey: open.key, exact: true });
    return true;
  }

  private expireWhere(matches: (open: DetailOpen) => boolean): boolean {
    let changed = false;
    for (const open of this.opens.values()) {
      if (matches(open)) changed = this.expire(open.id) || changed;
    }
    return changed;
  }

  close(id: number): void {
    if (this.expire(id)) this.publish();
  }

  deny(scope: { room: true } | { messageId: string }): void {
    const seq = ++this.sequence;
    if ("room" in scope) this.lastRoomDenial = seq;
    else this.messageDenials.set(scope.messageId, seq);
    this.expireWhere(
      (open) => "room" in scope || open.messageId === scope.messageId,
    );
    this.publish();
  }

  setRoomDenied(denied: boolean): void {
    if (this.roomDenied === denied) return;
    this.roomDenied = denied;
    if (denied) this.deny({ room: true });
    else this.publish();
  }

  private matchesMarks(open: DetailOpen, marks: Marks | undefined): boolean {
    const kinds = marks?.get(open.messageId);
    const items = this.client.getQueryData<
      Awaited<ReturnType<typeof fetchChangeRequests>>
    >(open.key);
    return (
      kinds !== undefined &&
      open.kinds.every((kind) => kinds.includes(kind)) &&
      (items?.every(({ kind }) => kinds.includes(kind)) ?? true)
    );
  }

  checkLoadedDetail(id: number): void {
    const open = this.opens.get(id);
    if (open === undefined) return;
    const marks = this.client.getQueryState<Marks>(
      changeRequestKeys.marks(this.roomId),
    );
    if (
      marks?.status !== "success" ||
      (marks.dataUpdateCount !== open.marksUpdateCount &&
        !this.matchesMarks(open, marks.data))
    )
      this.close(id);
  }

  hideMissingMarks(marks: Marks | undefined): void {
    if (this.expireWhere((open) => !this.matchesMarks(open, marks)))
      this.publish();
  }

  expireSurface(surface: ChangeRequestSurface): void {
    if (this.expireWhere((open) => open.surface === surface)) this.publish();
  }

  keepThread(parentMessageId: string | null): void {
    if (
      this.expireWhere(
        (open) =>
          open.surface !== "room" &&
          open.surface !== `thread:${parentMessageId}`,
      )
    )
      this.publish();
  }

  confirmDeleted(messageId: string): void {
    confirmChangeRequestTargetDeleted(this.client, this.roomId, messageId);
  }

  expireDeletedTarget(roomId: string, messageId: string): void {
    if (this.roomId !== roomId) return;
    this.expireWhere((open) => open.messageId === messageId);
    this.publish();
  }

  disposeAll(): void {
    if (this.expireWhere(() => true)) this.publish();
  }
}
