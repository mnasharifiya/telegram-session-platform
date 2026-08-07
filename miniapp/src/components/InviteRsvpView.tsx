import {
  useEffect,
  useRef,
  useState,
} from "react";

import {
  createRsvpRequestId,
  resolveInvite,
  respondToInvite,
  type InvitePreview,
  type RsvpStatus,
} from "../lib/inviteRsvpApi";

import "./InviteRsvpView.css";

type AuthenticationStatus =
  | "checking"
  | "verified"
  | "preview"
  | "error";

type InviteRsvpViewProps = {
  initData: string;
  authenticationStatus: AuthenticationStatus;
  authenticationError: string;
  viewerFirstName: string | null;
};

type LoadStatus =
  | "waiting"
  | "loading"
  | "ready"
  | "error";

type PendingOperation = {
  status: RsvpStatus;
  requestId: string;
};

function formatDateTime(
  value: string | null,
): string {
  if (!value) {
    return "Not scheduled";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Not scheduled";
  }

  return date.toLocaleString();
}

function responseLabel(
  status: InvitePreview["currentResponse"],
): string {
  switch (status) {
    case "accepted":
      return "Accepted";

    case "maybe":
      return "Maybe";

    case "declined":
      return "Declined";

    default:
      return "Awaiting response";
  }
}

function InviteRsvpView({
  initData,
  authenticationStatus,
  authenticationError,
  viewerFirstName,
}: InviteRsvpViewProps) {
  const [invite, setInvite] =
    useState<InvitePreview | null>(null);

  const [loadStatus, setLoadStatus] =
    useState<LoadStatus>("waiting");

  const [loadError, setLoadError] =
    useState("");

  const [reloadNumber, setReloadNumber] =
    useState(0);

  const [isResponding, setIsResponding] =
    useState(false);

  const [responseError, setResponseError] =
    useState("");

  const [responseMessage, setResponseMessage] =
    useState("");

  /*
   * A failed retry of the same response reuses the same
   * request identifier. Selecting another response
   * creates a new operation identifier.
   */
  const pendingOperation =
    useRef<PendingOperation | null>(null);

  useEffect(() => {
    if (authenticationStatus === "checking") {
      setLoadStatus("waiting");
      return;
    }

    if (authenticationStatus === "preview") {
      setLoadError(
        "Open this invitation through Telegram to verify your identity.",
      );
      setLoadStatus("error");
      return;
    }

    if (authenticationStatus === "error") {
      setLoadError(
        authenticationError ||
          "Telegram identity verification failed.",
      );
      setLoadStatus("error");
      return;
    }

    if (
      authenticationStatus !== "verified" ||
      !initData
    ) {
      setLoadError(
        "Telegram authentication information is unavailable.",
      );
      setLoadStatus("error");
      return;
    }

    let active = true;

    setLoadStatus("loading");
    setLoadError("");

    void resolveInvite(initData)
      .then((resolvedInvite) => {
        if (!active) {
          return;
        }

        setInvite(resolvedInvite);
        setLoadStatus("ready");
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }

        const message =
          error instanceof Error
            ? error.message
            : "The invitation could not be opened.";

        setLoadError(message);
        setLoadStatus("error");
      });

    return () => {
      active = false;
    };
  }, [
    authenticationStatus,
    authenticationError,
    initData,
    reloadNumber,
  ]);

  const submitResponse = async (
    status: RsvpStatus,
  ) => {
    if (
      isResponding ||
      !invite ||
      !initData
    ) {
      return;
    }

    let operation =
      pendingOperation.current;

    if (
      !operation ||
      operation.status !== status
    ) {
      operation = {
        status,
        requestId: createRsvpRequestId(),
      };

      pendingOperation.current =
        operation;
    }

    setIsResponding(true);
    setResponseError("");
    setResponseMessage("");

    try {
      const result =
        await respondToInvite(
          initData,
          status,
          operation.requestId,
        );

      /*
       * The operation completed, so a future response
       * change must use a new idempotency identifier.
       */
      pendingOperation.current = null;

      setInvite((currentInvite) => {
        if (!currentInvite) {
          return currentInvite;
        }

        return {
          ...currentInvite,
          currentResponse: result.status,
          useCount: result.useCount,
          hasCapacity:
            result.useCount < result.maxUses,
        };
      });

      switch (result.status) {
        case "accepted":
          setResponseMessage(
            "You accepted this invitation.",
          );
          break;

        case "maybe":
          setResponseMessage(
            "Your response was recorded as maybe.",
          );
          break;

        case "declined":
          setResponseMessage(
            "You declined this invitation.",
          );
          break;
      }

      /*
       * Resolve again after an affirmative response.
       * The privacy-limited RPC can now return the
       * participant agenda.
       */
      if (
        result.status === "accepted" ||
        result.status === "maybe"
      ) {
        try {
          const refreshedInvite =
            await resolveInvite(initData);

          setInvite(refreshedInvite);
        } catch {
          /*
           * The RSVP is already safely recorded.
           * Failure to refresh does not reverse it.
           */
        }
      }
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "Your response could not be recorded.";

      setResponseError(message);
    } finally {
      setIsResponding(false);
    }
  };

  const closeMiniApp = () => {
    window.Telegram?.WebApp?.close();
  };

  const hostName = invite
    ? [
        invite.host.firstName,
        invite.host.lastName,
      ]
        .filter(Boolean)
        .join(" ")
    : "";

  const participantLimitReached =
    invite !== null &&
    !invite.hasCapacity &&
    invite.currentResponse !== "accepted";

  return (
    <main className="invite-page">
      <section className="invite-hero">
        <div className="invite-brand-mark">
          S
        </div>

        <p className="invite-eyebrow">
          PROJECT SESSION INVITATION
        </p>

        <h1>
          {viewerFirstName
            ? `Hello, ${viewerFirstName}`
            : "Session invitation"}
        </h1>

        <p>
          Review the host-approved information before
          responding.
        </p>
      </section>

      {loadStatus === "waiting" && (
        <section
          className="invite-status-card"
          aria-live="polite"
        >
          <div className="invite-spinner" />

          <h2>Verifying Telegram identity</h2>

          <p>
            Confirming that this invitation was opened
            securely through Telegram.
          </p>
        </section>
      )}

      {loadStatus === "loading" && (
        <section
          className="invite-status-card"
          aria-live="polite"
        >
          <div className="invite-spinner" />

          <h2>Opening invitation</h2>

          <p>
            Validating the invitation and loading its
            approved context.
          </p>
        </section>
      )}

      {loadStatus === "error" && (
        <section className="invite-status-card error">
          <div className="invite-error-mark">
            !
          </div>

          <h2>Invitation unavailable</h2>

          <p>{loadError}</p>

          {authenticationStatus === "verified" && (
            <button
              type="button"
              className="invite-primary-button"
              onClick={() => {
                setReloadNumber(
                  (current) => current + 1,
                );
              }}
            >
              Try Again
            </button>
          )}

          <button
            type="button"
            className="invite-text-button"
            onClick={closeMiniApp}
          >
            Close
          </button>
        </section>
      )}

      {loadStatus === "ready" && invite && (
        <section className="invite-session-card">
          <div className="invite-card-heading">
            <div>
              <p className="invite-eyebrow">
                {invite.sessionType.toUpperCase()} SESSION
              </p>

              <h2>{invite.title}</h2>
            </div>

            <span
              className={
                "invite-response-badge " +
                invite.currentResponse
              }
            >
              {responseLabel(
                invite.currentResponse,
              )}
            </span>
          </div>

          <div className="invite-reference">
            <span>Reference</span>
            <strong>
              {invite.sessionReference}
            </strong>
          </div>

          <div className="invite-host">
            <span>Hosted by</span>
            <strong>{hostName}</strong>
          </div>

          {invite.organization && (
            <div className="invite-organization">
              {invite.organization}
            </div>
          )}

          <section className="invite-context-card">
            <small>APPROVED CONTEXT CAPSULE</small>

            <p>{invite.approvedContext}</p>
          </section>

          <div className="invite-detail-grid">
            <div>
              <span>Scheduled</span>
              <strong>
                {formatDateTime(
                  invite.scheduledAt,
                )}
              </strong>
            </div>

            <div>
              <span>Duration</span>
              <strong>
                {invite.durationMinutes
                  ? `${invite.durationMinutes} minutes`
                  : "Not specified"}
              </strong>
            </div>

            <div>
              <span>Invitation expires</span>
              <strong>
                {formatDateTime(
                  invite.expiresAt,
                )}
              </strong>
            </div>

            <div>
              <span>Accepted participants</span>
              <strong>
                {invite.useCount} of{" "}
                {invite.maxUses}
              </strong>
            </div>
          </div>

          {invite.agenda && (
            <section className="invite-agenda-card">
              <small>SESSION AGENDA</small>
              <p>{invite.agenda}</p>
            </section>
          )}

          {invite.viewerRole === "host" ? (
            <div className="invite-information-message">
              You are the host of this session. Hosts do
              not respond to their own invitations.
            </div>
          ) : (
            <>
              {participantLimitReached && (
                <div className="invite-capacity-warning">
                  The accepted-participant limit has been
                  reached. You may still respond Maybe or
                  Decline.
                </div>
              )}

              {responseError && (
                <div
                  className="invite-response-error"
                  role="alert"
                >
                  <strong>
                    Response not recorded
                  </strong>
                  <span>{responseError}</span>
                </div>
              )}

              {responseMessage && (
                <div
                  className="invite-response-success"
                  role="status"
                >
                  {responseMessage}
                </div>
              )}

              <div className="invite-response-actions">
                <button
                  type="button"
                  className="invite-decline-button"
                  disabled={isResponding}
                  onClick={() => {
                    void submitResponse(
                      "declined",
                    );
                  }}
                >
                  {isResponding
                    ? "Saving…"
                    : "Decline"}
                </button>

                <button
                  type="button"
                  className="invite-maybe-button"
                  disabled={isResponding}
                  onClick={() => {
                    void submitResponse(
                      "maybe",
                    );
                  }}
                >
                  Maybe
                </button>

                <button
                  type="button"
                  className="invite-primary-button"
                  disabled={
                    isResponding ||
                    participantLimitReached
                  }
                  onClick={() => {
                    void submitResponse(
                      "accepted",
                    );
                  }}
                >
                  {isResponding
                    ? "Saving…"
                    : "Accept Invitation"}
                </button>
              </div>
            </>
          )}

          <p className="invite-privacy-note">
            Only the Context Capsule selected by the host
            was shown before your affirmative response.
            The original Telegram conversation remains
            private.
          </p>

          <button
            type="button"
            className="invite-text-button"
            onClick={closeMiniApp}
          >
            Close Mini App
          </button>
        </section>
      )}

      <footer className="invite-footer">
        Temporary by design · Private by default
      </footer>
    </main>
  );
}

export default InviteRsvpView;
