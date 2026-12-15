// #506 AC-1（C-240 の 5）：ホームへ移った理由の知らせは、決まった印があるときだけ出し、読んだ印は履歴から消す。
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { describe, expect, it } from "vitest";
import { accessLostState, accessLostText } from "./access-kinds";
import { ManagementAccessLostNotice } from "./ManagementAccessLostNotice";

function Probe() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="url">{pathname + search + hash}</p>
      <p data-testid="state">{JSON.stringify(state)}</p>
      <button
        type="button"
        onClick={() =>
          void navigate("/next", {
            state: accessLostState("channelManage"),
          })
        }
      >
        移る
      </button>
    </>
  );
}

function open(state: unknown) {
  render(
    <MemoryRouter
      initialEntries={[
        { pathname: "/home", search: "?tab=1", hash: "#top", state },
      ]}
    >
      <ManagementAccessLostNotice />
      <Probe />
    </MemoryRouter>,
  );
}
const historyState = () => screen.getByTestId("state").textContent;

describe("#506 AC-1 資格を失った理由の知らせ", () => {
  it("#506 AC-1 印があれば知らせを出し、住所を変えずに印を消す。知らせは残る", async () => {
    open(accessLostState("department"));
    expect(screen.getByRole("status").textContent).toBe(
      accessLostText("department"),
    );
    await waitFor(() => expect(historyState()).toBe("null"));
    expect(screen.getByTestId("url").textContent).toBe("/home?tab=1#top");
    expect(screen.getByRole("status").textContent).toBe(
      accessLostText("department"),
    );
  });

  it("#506 AC-1 表示したまま次の印が来たら、その印も消す", async () => {
    open(null);
    await userEvent.setup().click(screen.getByRole("button", { name: "移る" }));
    await waitFor(() =>
      expect(screen.getByTestId("url").textContent).toBe("/next"),
    );
    await waitFor(() => expect(historyState()).toBe("null"));
  });

  it.each([
    ["印が無い", null],
    ["文字列の state", "managementAccessLost"],
    ["別の印", { other: "department" }],
    ["知らない種類", { managementAccessLost: "unknown" }],
    ["文字列でない種類", { managementAccessLost: ["department"] }],
  ])("#506 AC-1 %sなら知らせを出さず、履歴を変えない", async (_name, state) => {
    open(state);
    await Promise.resolve();
    expect(screen.queryByRole("status")).toBeNull();
    expect(historyState()).toBe(JSON.stringify(state));
  });
});
