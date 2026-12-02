import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClientForm } from "./ClientForm";

function renderForm(rejection?: Record<string, unknown>) {
  const onSave = vi.fn(async () => {
    if (rejection) throw rejection;
  });
  render(<ClientForm mode="create" onSave={onSave} onCancel={vi.fn()} />);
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

describe("#410 コード変更と名前変更の独立したフォーム", () => {
  const client = {
    id: "testclient_410",
    code: "QWA",
    name: "[UNIT_TEST_410]対象",
    active: true,
    version: 1,
  };
  it("#410 AC-1: F-1 コードのフォームは現在値のコード欄だけを持ち、名前は文字で表示する", async () => {
    const onSave = vi.fn(async () => {});
    render(
      <ClientForm
        mode="code"
        client={client}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const code = screen.getByRole("textbox", {
      name: "取引先コード",
    }) as HTMLInputElement;
    expect(code.value).toBe("QWA");
    expect(code.maxLength).toBe(3);
    expect(screen.queryByRole("textbox", { name: "取引先名" })).toBeNull();
    expect(
      screen.getByText(new RegExp(client.name.replace(/[\[\]]/g, "\\$&"))),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "英大文字3文字で入力してください。案件で使ったり案件番号を発行したりした後は変更できません",
      ),
    ).toBeTruthy();
    fireEvent.change(code, { target: { value: "QWB" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledExactlyOnceWith({ code: "QWB" }),
    );
  });

  it.each(["ab1", "AB", "ABCD", ""])(
    "#410 AC-1: F-1 コードの形式外入力 %s は送らず欄に示す",
    async (value) => {
      const onSave = vi.fn(async () => {});
      render(
        <ClientForm
          mode="code"
          client={client}
          onSave={onSave}
          onCancel={vi.fn()}
        />,
      );
      const code = screen.getByRole("textbox", { name: "取引先コード" });
      fireEvent.change(code, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(code.getAttribute("aria-invalid")).toBe("true"),
      );
      expectLinkedError(code, "取引先コードは英大文字3文字で入力してください");
      expect(onSave).not.toHaveBeenCalled();
    },
  );

  it("#410 AC-1: F-1 名前のフォームは名前だけを検証し、非表示のコードが不正でも保存できる", async () => {
    const onSave = vi.fn(async () => {});
    render(
      <ClientForm
        mode="rename"
        client={{ ...client, code: "" }}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("textbox", { name: "取引先コード" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "取引先名" }), {
      target: { value: "[UNIT_TEST_410]改名" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledExactlyOnceWith({
        name: "[UNIT_TEST_410]改名",
      }),
    );
  });

  it("#410 AC-1: F-1 コードのフォームは非表示の名前の検証で保存を妨げない", async () => {
    const onSave = vi.fn(async () => {});
    render(
      <ClientForm
        mode="code"
        client={{ ...client, name: "" }}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "取引先コード" }), {
      target: { value: "QWB" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledExactlyOnceWith({ code: "QWB" }),
    );
  });

  it.each([
    {
      reason: "reserved_code",
      message: "社内の取引先（INT）のコードは変更できません",
    },
    {
      reason: "client_in_use",
      message: "この取引先は案件で使われているため、コードは変更できません",
    },
    {
      reason: "case_number_issued",
      message:
        "この取引先で案件番号を発行したことがあるため、コードは変更できません",
    },
  ])(
    "#410 AC-2: F-4 理由 $reason の409をコード欄に結び付け、入力とフォーカスを保つ",
    async ({ reason, message }) => {
      const onSave = vi.fn(async () => {
        throw {
          status: 409,
          code: "CONFLICT",
          reason,
          fields: ["code"],
          message,
        };
      });
      render(
        <ClientForm
          mode="code"
          client={client}
          onSave={onSave}
          onCancel={vi.fn()}
        />,
      );
      const code = screen.getByRole("textbox", {
        name: "取引先コード",
      }) as HTMLInputElement;
      fireEvent.change(code, { target: { value: "QWB" } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(code.getAttribute("aria-invalid")).toBe("true"),
      );
      expectLinkedError(code, message);
      expect(document.activeElement).toBe(code);
      expect(code.value).toBe("QWB");
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each([undefined, ["name"]])(
    "#410 AC-2: F-4 コード欄に対応しないfields %s の409は全体に出す",
    async (fields) => {
      const message = "他の人が先に更新しました。読み込み直してください";
      const onSave = vi.fn(async () => {
        throw { status: 409, code: "CONFLICT", fields, message };
      });
      render(
        <ClientForm
          mode="code"
          client={client}
          onSave={onSave}
          onCancel={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(
        screen
          .getByRole("textbox", { name: "取引先コード" })
          .getAttribute("aria-invalid"),
      ).not.toBe("true");
    },
  );

  it("#410 AC-1: F-1 コード変更の送信中は多重送信せず、入力を保つ", async () => {
    let resolveSave!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveSave = resolve;
    });
    const onSave = vi.fn(() => gate);
    render(
      <ClientForm
        mode="code"
        client={client}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    try {
      const pending = await screen.findByRole("button", { name: "保存中" });
      expect((pending as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(pending);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(
        (
          screen.getByRole("textbox", {
            name: "取引先コード",
          }) as HTMLInputElement
        ).value,
      ).toBe("QWA");
    } finally {
      resolveSave();
    }
    await screen.findByRole("button", { name: "保存" });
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
        mode="rename"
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
