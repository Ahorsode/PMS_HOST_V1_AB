import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManualPaymentDialog, type ManualPaymentDetails } from "./ManualPaymentDialog";

// Uses react-dom directly (no @testing-library/react, which the app does not depend on).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const details: ManualPaymentDetails = {
  amountLabel: "GHS 470.00",
  amountValue: "470.00",
  planName: "Business Plus",
  network: "MTN Mobile Money",
  momoNumber: "055 410 1675",
  accountName: "Benjamin Delali Ahorsode",
  reference: "Sunrise Farm",
  instructions: "Send the amount with your farm name as the reference.",
};

let container: HTMLDivElement;
let root: Root;

async function render(ui: ReactElement) {
  await act(async () => root.render(ui));
}

/** A button by its accessible name: aria-label, or its text when there is none. */
function button(name: string) {
  const found = Array.from(document.body.querySelectorAll("button")).find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button named "${name}"`);
  return found;
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
}

describe("ManualPaymentDialog", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("shows every payment detail when open", async () => {
    await render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Pay by Mobile Money");
    expect(dialog?.textContent).toContain("Send GHS 470.00 for Business Plus.");
    for (const text of ["MTN Mobile Money", "055 410 1675", "Benjamin Delali Ahorsode", "Sunrise Farm"]) {
      expect(dialog?.textContent).toContain(text);
    }
  });

  it("copies the number without spaces and the amount without the currency", async () => {
    await render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);

    await click(button("Copy momo number"));
    expect(writeText).toHaveBeenLastCalledWith("0554101675");
    expect(button("MoMo number copied")).toBeTruthy();

    await click(button("Copy amount"));
    expect(writeText).toHaveBeenLastCalledWith("470.00");

    await click(button("Copy account name"));
    expect(writeText).toHaveBeenLastCalledWith("Benjamin Delali Ahorsode");

    await click(button("Copy reference"));
    expect(writeText).toHaveBeenLastCalledWith("Sunrise Farm");
  });

  it("copies all details at once", async () => {
    await render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    await click(button("Copy all details"));
    expect(writeText).toHaveBeenLastCalledWith(
      "Amount: GHS 470.00\nNetwork: MTN Mobile Money\nMoMo number: 055 410 1675\nAccount name: Benjamin Delali Ahorsode\nReference: Sunrise Farm",
    );
  });

  it("says so when copying fails", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    // jsdom has no execCommand; the fallback reports failure.
    document.execCommand = vi.fn().mockReturnValue(false);
    await render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    await click(button("Copy momo number"));
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Could not copy");
  });

  it("closes from the Done button", async () => {
    const onOpenChange = vi.fn();
    await render(<ManualPaymentDialog open onOpenChange={onOpenChange} details={details} />);
    await click(button("Done"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders nothing without details", async () => {
    await render(<ManualPaymentDialog open onOpenChange={() => {}} details={null} />);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});
