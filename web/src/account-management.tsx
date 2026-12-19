import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";

type Account = { id: number; username: string; role: string; enabled: boolean };
type Confirmation = { account: Account; action: "reset" | "disable" };
const endpoint = "/api/admin/accounts";
const buttonStyle =
  "rounded border border-(--page-rule) px-3 py-1.5 disabled:opacity-60";
const inputStyle = "min-w-0 rounded border border-(--page-rule) px-2 py-1";

async function request(path: string, method = "GET", data?: object) {
  const response = await fetch(endpoint + path, {
    method,
    ...(data && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      body?.error ?? `Request failed (${response.status}). Please try again.`,
    );
  }
  return response;
}

export function AccountManagement({
  username,
  onClose,
}: {
  username: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmationForm = useRef<HTMLFormElement>(null);
  const list = useQuery({
    queryKey: ["admin-accounts"],
    queryFn: async (): Promise<Account[]> => (await request("")).json(),
    retry: false,
  });
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!confirmation) return;
    confirmationForm.current
      ?.querySelector<HTMLElement>(
        confirmation.action === "reset" ? "input" : "button:last-child",
      )
      ?.focus();
  }, [confirmation]);

  function ask(account: Account, action: Confirmation["action"]) {
    setError("");
    setSuccess("");
    setConfirmation({ account, action });
  }

  async function mutate(
    path: string,
    method: string,
    message: string,
    data?: object,
  ) {
    setPending(true);
    setError("");
    setSuccess("");
    try {
      await request(path, method, data);
      setConfirmation(null);
      setSuccess(message);
      await list.refetch();
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Request failed. Please try again.",
      );
      return false;
    } finally {
      setPending(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (
      await mutate("", "POST", "Member created.", {
        username: data.get("username"),
        password: data.get("password"),
      })
    )
      form.reset();
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmation) return;
    const { account, action } = confirmation;
    if (action === "reset") {
      void mutate(`/${account.id}/password`, "PUT", "Password reset.", {
        password: new FormData(event.currentTarget).get("password"),
      });
    } else {
      void mutate(`/${account.id}/disable`, "POST", "Member disabled.");
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Manage accounts"
      onClose={onClose}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      className="m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded bg-(--panel-bg) p-4 text-(--page-fg) shadow-xl backdrop:bg-black/40"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Manage accounts</h2>
          <button
            type="button"
            className={buttonStyle}
            disabled={pending}
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </div>
        {list.isPending && <p>Loading accounts…</p>}
        {list.isError && (
          <p role="alert">
            Could not load accounts.{" "}
            <button
              type="button"
              className="underline"
              onClick={() => void list.refetch()}
            >
              Retry
            </button>
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {list.data?.map((account) => (
            <li
              key={account.id}
              className="flex flex-col gap-2 rounded border border-(--page-rule) p-3"
            >
              <div className="wrap-anywhere font-semibold">
                {account.username}
              </div>
              <p className="text-sm">
                {account.role === "administrator" ? "Administrator" : "Member"}{" "}
                · {account.enabled ? "Enabled" : "Disabled"}
              </p>
              {account.username !== username && account.role === "member" && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={buttonStyle}
                    disabled={pending || !!confirmation}
                    onClick={() => ask(account, "reset")}
                  >
                    Reset password
                  </button>
                  <button
                    type="button"
                    className={buttonStyle}
                    disabled={pending || !!confirmation}
                    onClick={() =>
                      account.enabled
                        ? ask(account, "disable")
                        : void mutate(
                            `/${account.id}/enable`,
                            "POST",
                            "Member re-enabled.",
                          )
                    }
                  >
                    {account.enabled ? "Disable" : "Re-enable"}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {confirmation && (
          <form
            ref={confirmationForm}
            onSubmit={confirm}
            className="flex flex-col gap-2 rounded border border-(--page-rule) p-3"
          >
            <h3 className="wrap-anywhere font-semibold">
              {confirmation.action === "reset"
                ? "Reset password for"
                : "Disable"}{" "}
              {confirmation.account.username}?
            </h3>
            <p>Existing sessions will be signed out.</p>
            {confirmation.action === "reset" && (
              <label className="flex flex-col gap-1">
                New password
                <input
                  className={inputStyle}
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={buttonStyle} disabled={pending}>
                {confirmation.action === "reset"
                  ? "Confirm reset"
                  : "Confirm disable"}
              </button>
              <button
                type="button"
                className={buttonStyle}
                disabled={pending}
                onClick={() => setConfirmation(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        <form onSubmit={create} className="flex flex-col gap-2">
          <h3 className="font-semibold">Create member</h3>
          <label className="flex flex-col gap-1">
            Username
            <input
              className={inputStyle}
              name="username"
              autoComplete="off"
              required
            />
          </label>
          <label className="flex flex-col gap-1">
            Password
            <input
              className={inputStyle}
              name="password"
              type="password"
              autoComplete="new-password"
              required
            />
          </label>
          <button
            type="submit"
            className={buttonStyle}
            disabled={pending || !!confirmation}
          >
            Create member
          </button>
        </form>
        {(pending || error || success) && (
          <div className="sticky bottom-0 rounded border border-(--page-rule) bg-(--panel-bg) p-2">
            {pending && <p>Saving…</p>}
            {error && (
              <p role="alert" className="wrap-anywhere text-red-700">
                {error}
              </p>
            )}
            {success && <p role="status">{success}</p>}
          </div>
        )}
      </div>
    </dialog>
  );
}
