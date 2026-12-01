import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClientForm } from "./ClientForm";

function renderForm(rejection?: Record<string, unknown>) {
  const onSave = vi.fn(async () => {
    if (rejection) throw rejection;
  });
  render(<ClientForm onSave={onSave} onCancel={vi.fn()} />);
  return onSave;
}

async function submitValidValues(onSave: ReturnType<typeof vi.fn>) {
  fireEvent.change(screen.getByLabelText("取引先コード"), {
    target: { value: "ABC" },
  });
  fireEvent.change(screen.getByLabelText("取引先名"), {
    target: { value: "[UNIT_TEST_207]取引先" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登録" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
}

describe("#207 AC-1: ClientForm の保存失敗の示し方", () => {
  it("#207 AC-1: 新規登録のフォームは、コードと名前が空で始まる", () => {
    renderForm();
    expect(
      (screen.getByLabelText("取引先コード") as HTMLInputElement).value,
    ).toBe("");
    expect((screen.getByLabelText("取引先名") as HTMLInputElement).value).toBe(
      "",
    );
  });

  it("#207 AC-1: 422 でも項目がなければ、全体の失敗として示す", async () => {
    const onSave = renderForm({ status: 422, code: "VALIDATION_ERROR" });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toMatch(/\S/);
    expect(
      screen.getByLabelText("取引先名").getAttribute("aria-invalid"),
    ).not.toBe("true");
    expect(
      screen.getByLabelText("取引先コード").getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("#207 AC-1: 422 で項目が空の配列でも、全体の失敗として示す", async () => {
    const onSave = renderForm({
      status: 422,
      code: "VALIDATION_ERROR",
      fields: [],
    });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toMatch(/\S/);
    expect(
      screen.getByLabelText("取引先名").getAttribute("aria-invalid"),
    ).not.toBe("true");
    expect(
      screen.getByLabelText("取引先コード").getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("#412 AC-3: 409 CONFLICT で fields が name なら、名前の欄にサーバーの文言を出し、全体の失敗にしない", async () => {
    const onSave = renderForm({
      status: 409,
      code: "CONFLICT",
      message: "[UNIT_TEST_207]重複",
      fields: ["name"],
    });
    await submitValidValues(onSave);
    const name = screen.getByLabelText("取引先名");
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expectLinkedError(name, "[UNIT_TEST_207]重複");
    expect(
      screen.getByLabelText("取引先コード").getAttribute("aria-invalid"),
    ).not.toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#207 AC-1: 500 は全体の失敗として示す", async () => {
    const onSave = renderForm({ status: 500, code: "INTERNAL_ERROR" });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toMatch(/\S/);
    expect(
      screen.getByLabelText("取引先名").getAttribute("aria-invalid"),
    ).not.toBe("true");
    expect(
      screen.getByLabelText("取引先コード").getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("#207 AC-1: 422 の項目のエラーは、サーバーの文言が空でも欄に示す", async () => {
    const onSave = renderForm({
      status: 422,
      code: "VALIDATION_ERROR",
      message: "",
      fields: ["name"],
    });
    await submitValidValues(onSave);
    await waitFor(() =>
      expect(
        screen.getByLabelText("取引先名").getAttribute("aria-invalid"),
      ).toBe("true"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#207 AC-1: 409 でサーバーの文言が空でも、空でない案内を示す", async () => {
    const onSave = renderForm({ status: 409, code: "CONFLICT", message: "" });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toMatch(/\S/);
  });

  it("#298 AC-5: 409 かつ CONFLICT は、サーバーの文言を全体の失敗として示す", async () => {
    const onSave = renderForm({
      status: 409,
      code: "CONFLICT",
      message: "[UNIT_TEST_298]重複しています",
    });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "[UNIT_TEST_298]重複しています",
    );
  });

  it("#298 AC-5: 409 でも、コードが SESSION_USER_MISMATCH なら、サーバーの文言ではなく、ふつうの失敗の文を示す", async () => {
    const onSave = renderForm({
      status: 409,
      code: "SESSION_USER_MISMATCH",
      message: "[UNIT_TEST_298]別の利用者のセッションです",
    });
    await submitValidValues(onSave);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "保存できませんでした。時間をおいて、もう一度お試しください。",
    );
    expect(alert.textContent).not.toContain("別の利用者のセッションです");
  });
});

function expectLinkedError(field: HTMLElement, message: string) {
  const describedBy = field.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  expect(
    (describedBy ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent),
  ).toContain(message);
}

describe("#412 AC-3: 重複を描画中の入力欄に結び付ける", () => {
  it("#412 AC-3: 409 CONFLICT で fields が code なら、コードの欄にサーバーの文言を出し、欄と結び付ける", async () => {
    const onSave = renderForm({
      status: 409,
      code: "CONFLICT",
      message:
        "同じ取引先コードの取引先があります。別のコードを入力してください",
      fields: ["code"],
    });
    await submitValidValues(onSave);
    const code = screen.getByLabelText("取引先コード") as HTMLInputElement;
    const name = screen.getByLabelText("取引先名") as HTMLInputElement;
    await waitFor(() => expect(code.getAttribute("aria-invalid")).toBe("true"));
    expectLinkedError(
      code,
      "同じ取引先コードの取引先があります。別のコードを入力してください",
    );
    expect(name.getAttribute("aria-invalid")).not.toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(code.value).toBe("ABC");
    expect(name.value).toBe("[UNIT_TEST_207]取引先");
  });

  it.each([
    { fields: ["code"], label: "取引先コード" },
    { fields: ["name"], label: "取引先名" },
    { fields: ["code", "name"], label: "取引先コード" },
    { fields: ["unknown", "name"], label: "取引先名" },
  ])(
    "#412 AC-3: 重複の欄のエラーでは、フォーカスがその欄に移る（$fields）",
    async ({ fields, label }) => {
      const onSave = renderForm({
        status: 409,
        code: "CONFLICT",
        message: "[UNIT_TEST_412]重複した欄を確認してください",
        fields,
      });
      await submitValidValues(onSave);
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByLabelText(label)),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each([
    {
      field: "code",
      label: "取引先コード",
      message:
        "同じ取引先コードの取引先があります。別のコードを入力してください",
    },
    {
      field: "name",
      label: "取引先名",
      message: "同じ名前の取引先があります。別の名前を入力してください",
    },
  ])(
    "#412 AC-3: 409 CONFLICT で文言が空でも、欄に空でない既定の文を出す（$field）",
    async ({ field, label, message }) => {
      const onSave = renderForm({
        status: 409,
        code: "CONFLICT",
        message: "",
        fields: [field],
      });
      await submitValidValues(onSave);
      const input = screen.getByLabelText(label);
      await waitFor(() =>
        expect(input.getAttribute("aria-invalid")).toBe("true"),
      );
      expectLinkedError(input, message);
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("#412 AC-3: SESSION_USER_MISMATCH の 409 は、fields があっても欄にせず全体に出す", async () => {
    const onSave = renderForm({
      status: 409,
      code: "SESSION_USER_MISMATCH",
      message: "[UNIT_TEST_412]別の利用者のセッションです",
      fields: ["code", "name"],
    });
    await submitValidValues(onSave);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "保存できませんでした。時間をおいて、もう一度お試しください。",
    );
    expect(
      screen.getByLabelText("取引先コード").getAttribute("aria-invalid"),
    ).not.toBe("true");
    expect(
      screen.getByLabelText("取引先名").getAttribute("aria-invalid"),
    ).not.toBe("true");
  });

  it("#412 AC-3: 名前の変更のフォームで fields が code だけなら、全体に出す", async () => {
    const onSave = vi.fn(async () => {
      throw {
        status: 409,
        code: "CONFLICT",
        message: "[UNIT_TEST_412]重複を確認してください",
        fields: ["code"],
      };
    });
    render(
      <ClientForm
        client={{
          id: "testclient_412",
          code: "ABC",
          name: "[UNIT_TEST_412]変更前",
          active: true,
          version: 1,
        }}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const name = screen.getByLabelText("取引先名") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "[UNIT_TEST_412]変更後" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "[UNIT_TEST_412]重複を確認してください",
    );
    expect(screen.queryByRole("textbox", { name: "取引先コード" })).toBeNull();
    expect(name.getAttribute("aria-invalid")).not.toBe("true");
    expect(name.value).toBe("[UNIT_TEST_412]変更後");
  });
});
