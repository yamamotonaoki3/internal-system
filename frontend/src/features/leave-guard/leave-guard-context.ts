// 離脱の確認の提供元（LeaveGuardProvider）と、見張り・ログアウトの確認の呼び出し側をつなぐ Context。
import { createContext } from "react";
import type { Location } from "react-router";

/** 入力欄が登録する離脱の見張り */
export type Guard = {
  /** 変更がある場合だけ、離脱前に破棄の確認を出す。省略時は変更あり */
  isDirty?: boolean;
  /** 一度だけの結果を受け取るまで離脱を待たせるか。操作の入口で同期に読む */
  busy?: () => boolean;
  /** 「破棄して離れる」を選んだときに呼ぶ（保存した下書きの削除など） */
  discard: () => void;
  /** 確認を閉じて留まるとき、入力欄へフォーカスを戻す */
  focus: () => void;
  /** パスが同じでも、このクエリの値が変われば止める */
  searchParam?: string;
};

export type ConfirmLeaveOptions = { focus?: () => void };

export type LeaveGuardContextValue = {
  /** 見張りを登録する。返す関数で外す */
  register: (guard: Guard) => () => void;
  /** 変更のある入力欄、または結果を待っている入力欄があるか */
  hasChanges: () => boolean;
  /** 確認を出し、離れてよいか（破棄して離れる）を返す。確認の待ち中・離脱の確認の表示中は、すぐ false */
  confirmLeave: (options?: ConfirmLeaveOptions) => Promise<boolean>;
  /** 止めたクエリの変更を再開したとき、移動先に起点の要素を一度だけ渡す */
  takeQueryNavigationOpener: (location: Location) => HTMLElement | null;
};

// 提供元がないとき（ルーターなしのテストなど）は null。離脱の確認だけが働かない
export const LeaveGuardContext = createContext<LeaveGuardContextValue | null>(
  null,
);
