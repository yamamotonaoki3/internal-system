// #539: 印の処理を差し替える remark プラグイン（remark-task-marker.ts）が作る構文木を確かめる。
// 画面の出力だけでは違いが出ないこと（項目の checked の値、項目の中に印の文字を足さないこと、足す節の種類）を見る。データは架空。
import { render } from "@testing-library/react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { remarkTaskMarker } from "./remark-task-marker";

type Node = {
  type: string;
  value?: string;
  checked?: boolean | null;
  children?: Node[];
};

function parse(body: string): Node {
  let tree: Node | undefined;
  const capture = () => (root: Node) => {
    tree = structuredClone(root);
  };
  render(
    <Markdown remarkPlugins={[remarkGfm, remarkTaskMarker, capture]}>
      {body}
    </Markdown>,
  );
  if (tree === undefined) throw new Error("構文木を取れませんでした");
  return tree;
}

const nodes = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(nodes),
];
const items = (tree: Node) =>
  nodes(tree).filter((node) => node.type === "listItem");
const texts = (tree: Node) =>
  nodes(tree)
    .filter((node) => node.type === "text")
    .map((node) => node.value);

describe("#539 印の処理を差し替えたあとの構文木", () => {
  it("#539: 項目の先頭の印は、これまでどおり項目の checked にし、本文の文字を足さない", () => {
    const tree = parse("- [x] 完了\n- [ ] 未完了\n- [X] 大文字");
    expect(items(tree).map((item) => item.checked)).toEqual([
      true,
      false,
      true,
    ]);
    expect(texts(tree)).toEqual(["完了", "未完了", "大文字"]);
  });

  it.each(["[ ]", "[x]", "[X]"])(
    "#539（U-4）: 項目の外の %s は、どの節の checked にもせず、text の節として残す",
    (marker) => {
      const tree = parse(`*\n${marker} [E2E_TEST]作業`);
      expect(
        nodes(tree).some((node) => typeof node.checked === "boolean"),
      ).toBe(false);
      // 解析ライブラリが隣り合う文字を1つの節にまとめる
      expect(texts(tree)).toEqual([`${marker} [E2E_TEST]作業`]);
    },
  );
});
