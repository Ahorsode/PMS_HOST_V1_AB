import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManualPaymentDialog, type ManualPaymentDetails } from "./ManualPaymentDialog";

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

describe("ManualPaymentDialog", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows every payment detail when open", () => {
    render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    expect(screen.getByRole("dialog", { name: "Pay by Mobile Money" })).toBeInTheDocument();
    expect(screen.getByText("Send GHS 470.00 for Business Plus.")).toBeInTheDocument();
    for (const text of ["MTN Mobile Money", "055 410 1675", "Benjamin Delali Ahorsode", "Sunrise Farm"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it("copies the number without spaces and the amount without the currency", async () => {
    render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy momo number" })));
    expect(writeText).toHaveBeenLastCalledWith("0554101675");
    expect(screen.getByRole("button", { name: "MoMo number copied" })).toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy amount" })));
    expect(writeText).toHaveBeenLastCalledWith("470.00");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy account name" })));
    expect(writeText).toHaveBeenLastCalledWith("Benjamin Delali Ahorsode");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy reference" })));
    expect(writeText).toHaveBeenLastCalledWith("Sunrise Farm");
  });

  it("copies all details at once", async () => {
    render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy all details" })));
    expect(writeText).toHaveBeenLastCalledWith(
      "Amount: GHS 470.00\nNetwork: MTN Mobile Money\nMoMo number: 055 410 1675\nAccount name: Benjamin Delali Ahorsode\nReference: Sunrise Farm",
    );
  });

  it("says so when copying fails", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    // jsdom has no execCommand; the fallback reports failure.
    document.execCommand = vi.fn().mockReturnValue(false);
    render(<ManualPaymentDialog open onOpenChange={() => {}} details={details} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy momo number" })));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy");
  });

  it("closes from the Done button", () => {
    const onOpenChange = vi.fn();
    render(<ManualPaymentDialog open onOpenChange={onOpenChange} details={details} />);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("renders nothing without details", () => {
    render(<ManualPaymentDialog open onOpenChange={() => {}} details={null} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
