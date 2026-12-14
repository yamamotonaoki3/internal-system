// 箇条書きの外で印と判定された [ ]・[x] を、書いたままの文字に戻す remark プラグイン（#539・U-4）。
// 解析ライブラリ（micromark-util-subtokenize 2.1.0）は、中身のない箇条書きの次の行の段落も、項目の先頭と判定する。
// そのままでは、印の文字が消え、開発の条件では内部の確かめが例外を出す。remark-gfm より後に指定して、処理を差し替える。

// mdast の変換の型は、この機能の依存に宣言していないため、使う項目だけを構造で書く
type Token = { type: string };
type MdNode = {
  type: string;
  value?: string;
  checked?: boolean | null;
  children?: MdNode[];
};
type CompileContext = {
  stack: MdNode[];
  enter(node: MdNode, token: Token): void;
  exit(token: Token): void;
  sliceSerialize(token: Token): string;
};

/** いまの段落の親が、この段落を先頭に持つ項目なら返す（印を処理してよいのは、この場合だけ） */
function taskItem({ stack }: CompileContext): MdNode | undefined {
  const parent = stack[stack.length - 2];
  return parent?.type === "listItem" && parent.children?.length === 1
    ? parent
    : undefined;
}

function exitCheckValue(this: CompileContext, token: Token): void {
  const item = taskItem(this);
  if (item) item.checked = token.type === "taskListCheckValueChecked";
}

function exitCheck(this: CompileContext, token: Token): void {
  if (taskItem(this)) return;
  const text: MdNode = { type: "text", value: this.sliceSerialize(token) };
  this.enter(text, token);
  this.exit(token);
}

export function remarkTaskMarker(this: { data(): object }): void {
  const data = this.data() as { fromMarkdownExtensions?: unknown[] };
  (data.fromMarkdownExtensions ??= []).push({
    exit: {
      taskListCheck: exitCheck,
      taskListCheckValueChecked: exitCheckValue,
      taskListCheckValueUnchecked: exitCheckValue,
    },
  });
}
