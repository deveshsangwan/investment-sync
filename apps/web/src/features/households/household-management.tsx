"use client";

import { useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api, type Id } from "@investment-sync/backend/api";
import { useCachedQuery } from "../../app/query-cache-provider";
import { Panel } from "../../components/portfolio-ui";
import { Button } from "../../components/ui/button";
import { formatExpiry, labelize } from "../../lib/format";
import { OperationMessage } from "./operation-message";
import {
  managementInputClass,
  useManagementOperation,
} from "./use-management-operation";

type Current = FunctionReturnType<typeof api.users.current>;
type Member = FunctionReturnType<typeof api.households.members>[number];

export function HouseholdManagement({ current }: { current: Current }) {
  const households = useCachedQuery(api.households.list);
  const members = useCachedQuery(api.households.members);
  const select = useMutation(api.households.select);
  const operation = useManagementOperation();

  return (
    <section className="mt-8 space-y-4" aria-label="Household sharing">
      <Panel title="Household members">
        {households && households.length > 1 && (
          <div className="mb-5">
            <p className="mb-2 text-xs text-muted-foreground">
              Each household keeps its own accounts and history.
            </p>
            <div className="flex flex-wrap gap-2">
              {households.map((household) => (
                <Button
                  key={household.id}
                  className="h-auto min-h-11 max-w-full whitespace-normal wrap-anywhere"
                  size="sm"
                  variant={household.isCurrent ? "secondary" : "outline"}
                  disabled={household.isCurrent || operation.isPending}
                  onClick={() =>
                    void operation.run(
                      () => select({ householdId: household.id }),
                      "Household changed.",
                    )
                  }
                >
                  {household.role === "viewer" && household.ownerEmail
                    ? `Shared by ${household.ownerEmail}`
                    : household.name}{" "}
                  ({household.role}){household.isCurrent ? " · Current" : ""}
                </Button>
              ))}
            </div>
          </div>
        )}
        <p className="mb-4 text-xs text-muted-foreground">
          Owners manage accounts, imports, and sharing. Viewers can read the
          portfolio.
        </p>
        {!members ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading members…
          </p>
        ) : (
          <ul className="divide-y divide-border/70">
            {members.map((member) => (
              <MemberRow key={member.id} member={member} current={current} />
            ))}
          </ul>
        )}
        <OperationMessage result={operation.result} className="mt-3" />
      </Panel>
      {current.role === "owner" && <InvitationManagement />}
    </section>
  );
}

function MemberRow({ member, current }: { member: Member; current: Current }) {
  const remove = useMutation(api.households.removeMember);
  const transfer = useMutation(api.households.transferOwnership);
  const operation = useManagementOperation();
  const [confirmation, setConfirmation] = useState<
    "remove" | "transfer" | null
  >(null);
  const [phrase, setPhrase] = useState("");
  const label = member.email ?? "Household member";

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-sm">
          <p className="break-all font-medium">
            {label}
            {member.userId === current.id ? " (you)" : ""}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Active · {labelize(member.role)}
          </p>
        </div>
        {current.role === "owner" && member.role === "viewer" && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={operation.isPending}
              onClick={() => {
                setConfirmation("transfer");
                setPhrase("");
              }}
            >
              Transfer ownership
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={operation.isPending}
              onClick={() => setConfirmation("remove")}
            >
              Remove
            </Button>
          </div>
        )}
      </div>
      {confirmation && (
        <form
          className="mt-3 space-y-3 rounded-lg border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void operation.run(
              async () => {
                if (confirmation === "transfer")
                  await transfer({ memberId: member.id, confirm: "TRANSFER" });
                else await remove({ memberId: member.id });
                setConfirmation(null);
              },
              confirmation === "transfer"
                ? "Ownership transferred. You are now a viewer."
                : "Member removed.",
            );
          }}
        >
          <p className="text-sm">
            {confirmation === "transfer"
              ? `Make ${label} the owner? You will become a viewer and pending invitations will be revoked. Type TRANSFER to confirm.`
              : `Remove ${label}? Their access to this household will end. Portfolio history stays here.`}
          </p>
          {confirmation === "transfer" && (
            <label className="block text-sm">
              Confirmation
              <input
                className={managementInputClass}
                value={phrase}
                onChange={(event) => setPhrase(event.target.value)}
                autoComplete="off"
              />
            </label>
          )}
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              variant="destructive"
              disabled={
                operation.isPending ||
                (confirmation === "transfer" && phrase !== "TRANSFER")
              }
            >
              {confirmation === "transfer"
                ? "Confirm transfer"
                : "Confirm removal"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setConfirmation(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <OperationMessage result={operation.result} className="mt-2" />
    </li>
  );
}

function InvitationManagement() {
  const [now, setNow] = useState(() => Date.now());
  const pending = useCachedQuery(api.households.pendingInvites, { now });
  const nextExpiry = pending?.reduce<number | undefined>(
    (earliest, invite) =>
      earliest === undefined
        ? invite.expiresAt
        : Math.min(earliest, invite.expiresAt),
    undefined,
  );

  useEffect(() => {
    if (nextExpiry === undefined) return;

    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(nextExpiry - Date.now(), 1), 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  const create = useAction(api.actions.householdInvites.create);
  const revoke = useMutation(api.households.revokeInvite);
  const [email, setEmail] = useState("");
  const [invitation, setInvitation] = useState<{
    id: Id<"householdInvites">;
    link: string;
  } | null>(null);
  const isPendingInvite = pending?.some(
    (invite) => invite.id === invitation?.id && invite.expiresAt > now,
  );
  const operation = useManagementOperation();

  return (
    <Panel title="Invite a viewer">
      <p className="mb-4 text-xs leading-5 text-muted-foreground">
        Create a link and share it yourself. The recipient must sign in with
        this verified email. Links expire after seven days and can be used once.
        Creating another link for the same email replaces the old one.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setInvitation(null);
          void operation.run(async () => {
            const result = await create({ email });
            setInvitation({
              id: result.inviteId,
              link: `${window.location.origin}/join#invite=${result.token}`,
            });
          }, "Invitation link created. Share it with the recipient.");
        }}
      >
        <label className="min-w-48 flex-1 text-sm">
          Invitee email
          <input
            type="email"
            required
            maxLength={254}
            className={managementInputClass}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <Button type="submit" disabled={operation.isPending}>
          Create invitation link
        </Button>
      </form>
      {invitation && isPendingInvite && (
        <div className="mt-4 space-y-2">
          <label className="block text-sm">
            Invitation link
            <input
              readOnly
              value={invitation.link}
              className={managementInputClass}
              onFocus={(event) => event.target.select()}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void operation.run(
                () => navigator.clipboard.writeText(invitation.link),
                "Invitation link copied.",
                "The link could not be copied. Select it and copy it yourself.",
              )
            }
          >
            Copy link
          </Button>
        </div>
      )}
      <OperationMessage result={operation.result} className="mt-3" />
      <h3 className="mt-6 text-sm font-medium">Pending invitations</h3>
      {!pending ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Loading invitations…
        </p>
      ) : pending.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          No pending invitations.
        </p>
      ) : (
        <ul className="divide-y divide-border/70">
          {pending.map((invite) => (
            <li
              key={invite.id}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0 text-sm">
                <p className="break-all">{invite.email}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Expires {formatExpiry(invite.expiresAt)}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={operation.isPending}
                onClick={() =>
                  void operation.run(async () => {
                    await revoke({ inviteId: invite.id });
                    setInvitation((shown) =>
                      shown?.id === invite.id ? null : shown,
                    );
                  }, "Invitation revoked.")
                }
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
