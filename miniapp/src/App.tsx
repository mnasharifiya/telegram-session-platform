import { useEffect, useMemo, useState } from "react";
import "./App.css";

import {
  authenticateTelegramUser,
  type VerifiedTelegramUser,
} from "./lib/telegramAuth";

import {
  createIdempotencyKey,
  createSessionDraft,
  type CreatedSession,
} from "./lib/sessionApi";


import InviteRsvpView from "./components/InviteRsvpView";

import {
  createInviteLink,
  createInviteRequestId,
  type CreatedInvite,
} from "./lib/inviteApi";

type SessionType = "professional" | "casual" | null;

type AppStep =
  | "purpose"
  | "context"
  | "setup"
  | "review"
  | "complete";

type RetentionPolicy = "expire" | "closed-record";

type AuthenticationStatus =
  | "checking"
  | "verified"
  | "preview"
  | "error";

function App() {
  const [step, setStep] = useState<AppStep>("purpose");
  const [selectedType, setSelectedType] =
    useState<SessionType>(null);

  const [context, setContext] = useState("");
  const [sessionTitle, setSessionTitle] = useState("");

  const [organization, setOrganization] = useState("");
  const [agenda, setAgenda] = useState("");
  const [meetingDate, setMeetingDate] = useState("");
  const [meetingTime, setMeetingTime] = useState("");
  const [duration, setDuration] = useState("45");

  const [expiryHours, setExpiryHours] = useState("24");
  const [retentionPolicy, setRetentionPolicy] =
    useState<RetentionPolicy>("expire");

  const [authenticationStatus, setAuthenticationStatus] =
    useState<AuthenticationStatus>("checking");

  const [verifiedUser, setVerifiedUser] =
    useState<VerifiedTelegramUser | null>(null);

  const [authenticationError, setAuthenticationError] =
    useState("");

  const [createdSession, setCreatedSession] =
    useState<CreatedSession | null>(null);

  const [isCreatingSession, setIsCreatingSession] =
    useState(false);

  const [sessionCreationError, setSessionCreationError] =
    useState("");

  /*
   * This UUID remains unchanged when the same request
   * is retried, preventing duplicate session records.
   */
  const [
    sessionCreationRequestId,
    setSessionCreationRequestId,
  ] = useState(() => createIdempotencyKey());


  const [inviteExpiryHours, setInviteExpiryHours] =
    useState("168");

  const [inviteMaxUses, setInviteMaxUses] =
    useState("10");

  const [createdInvite, setCreatedInvite] =
    useState<CreatedInvite | null>(null);

  const [isCreatingInvite, setIsCreatingInvite] =
    useState(false);

  const [inviteCreationError, setInviteCreationError] =
    useState("");

  const [inviteCopyStatus, setInviteCopyStatus] =
    useState<"idle" | "copied" | "error">("idle");

  const [inviteShareStatus, setInviteShareStatus] =
    useState<
      "idle" | "sharing" | "sent" | "error"
    >("idle");

  /*
   * Reused for retries of the same invite operation.
   * A new identifier is generated only for a genuinely
   * new invitation.
   */
  const [
    inviteCreationRequestId,
    setInviteCreationRequestId,
  ] = useState(() => createInviteRequestId());

  useEffect(() => {
    const telegramApp = window.Telegram?.WebApp;

    telegramApp?.ready();
    telegramApp?.expand();

    const rawInitData = telegramApp?.initData ?? "";

    if (!rawInitData) {
      setAuthenticationStatus("preview");
      return;
    }

    let active = true;

    void authenticateTelegramUser(rawInitData)
      .then((user) => {
        if (!active) {
          return;
        }

        setVerifiedUser(user);
        setAuthenticationStatus("verified");
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }

        const message =
          error instanceof Error
            ? error.message
            : "Telegram authentication failed.";

        setAuthenticationError(message);
        setAuthenticationStatus("error");
      });

    return () => {
      active = false;
    };
  }, []);

  const firstName =
    verifiedUser?.firstName ??
    (authenticationStatus === "preview"
      ? "Browser Preview"
      : "Telegram User");

  const selectedLabel = useMemo(() => {
    if (selectedType === "professional") {
      return "Professional Meeting";
    }

    if (selectedType === "casual") {
      return "Casual Conversation";
    }

    return "";
  }, [selectedType]);

  const canContinueSetup = useMemo(() => {
    if (selectedType === "professional") {
      return (
        sessionTitle.trim().length >= 3 &&
        organization.trim().length >= 2 &&
        agenda.trim().length >= 10 &&
        meetingDate.length > 0 &&
        meetingTime.length > 0
      );
    }

    if (selectedType === "casual") {
      return sessionTitle.trim().length >= 3;
    }

    return false;
  }, [
    selectedType,
    sessionTitle,
    organization,
    agenda,
    meetingDate,
    meetingTime,
  ]);

  const chooseType = (type: SessionType) => {
    setSelectedType(type);
  };

  const continueFromPurpose = () => {
    if (selectedType) {
      setStep("context");
    }
  };

  const continueFromContext = () => {
    if (context.trim().length >= 10) {
      setStep("setup");
    }
  };

  const continueToReview = () => {
    if (canContinueSetup) {
      setStep("review");
    }
  };

  const handleCreateSession = async () => {
    if (isCreatingSession) {
      return;
    }

    if (
      authenticationStatus !== "verified" ||
      !verifiedUser
    ) {
      setSessionCreationError(
        "Your Telegram identity is not verified. Reopen the Mini App through the bot.",
      );
      return;
    }

    if (!selectedType) {
      setSessionCreationError(
        "Select a session type before continuing.",
      );
      return;
    }

    const telegramApp = window.Telegram?.WebApp;
    const initData = telegramApp?.initData ?? "";

    if (!initData) {
      setSessionCreationError(
        "Telegram authentication data is unavailable. Close and reopen the Mini App through the bot.",
      );
      return;
    }

    let scheduledAt: string | null = null;

    if (selectedType === "professional") {
      const localDateTime = new Date(
        `${meetingDate}T${meetingTime}:00`,
      );

      if (Number.isNaN(localDateTime.getTime())) {
        setSessionCreationError(
          "The selected meeting date or time is invalid.",
        );
        return;
      }

      /*
       * The date/time input represents the user's local
       * time. Convert it to UTC before sending it.
       */
      scheduledAt = localDateTime.toISOString();
    }

    setIsCreatingSession(true);
    setSessionCreationError("");

    try {
      const session = await createSessionDraft(
        {
          initData,
          sessionType: selectedType,
          title: sessionTitle,
          contextCapsule: context,
          organization:
            selectedType === "professional"
              ? organization
              : null,
          agenda:
            selectedType === "professional"
              ? agenda
              : null,
          scheduledAt,
          durationMinutes:
            selectedType === "professional"
              ? Number(duration)
              : null,
          expiresAfterHours:
            selectedType === "casual"
              ? Number(expiryHours)
              : null,
          retentionPolicy,
        },
        sessionCreationRequestId,
      );

      setCreatedSession(session);
      setStep("complete");
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "The session draft could not be created.";

      /*
       * Keep the same idempotency key. A retry of this
       * operation will return the existing session if
       * the original request succeeded remotely.
       */
      setSessionCreationError(message);
    } finally {
      setIsCreatingSession(false);
    }
  };

  const handleCreateInvite = async () => {
    if (isCreatingInvite) {
      return;
    }

    if (!createdSession) {
      setInviteCreationError(
        "Create the session draft before generating an invitation.",
      );
      return;
    }

    if (
      authenticationStatus !== "verified" ||
      !verifiedUser
    ) {
      setInviteCreationError(
        "Your Telegram identity is not verified. Reopen the Mini App through the bot.",
      );
      return;
    }

    const initData =
      window.Telegram?.WebApp?.initData ?? "";

    if (!initData) {
      setInviteCreationError(
        "Telegram authentication data is unavailable. Close and reopen the Mini App through the bot.",
      );
      return;
    }

    const expiresInHours =
      Number(inviteExpiryHours);

    const maxUses =
      Number(inviteMaxUses);

    if (
      !Number.isInteger(expiresInHours) ||
      expiresInHours < 1 ||
      expiresInHours > 720
    ) {
      setInviteCreationError(
        "Invitation expiry must be between 1 hour and 30 days.",
      );
      return;
    }

    if (
      !Number.isInteger(maxUses) ||
      maxUses < 1 ||
      maxUses > 100
    ) {
      setInviteCreationError(
        "Participant limit must be between 1 and 100.",
      );
      return;
    }

    setIsCreatingInvite(true);
    setInviteCreationError("");
    setInviteCopyStatus("idle");

    try {
      const invite = await createInviteLink(
        {
          initData,
          sessionId: createdSession.id,
          expiresInHours,
          maxUses,
        },
        inviteCreationRequestId,
      );

      setCreatedInvite(invite);
      setInviteShareStatus("idle");
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : "The invitation could not be created.";

      /*
       * Keep the same request identifier so retrying
       * remains idempotent.
       */
      setInviteCreationError(message);
    } finally {
      setIsCreatingInvite(false);
    }
  };

  const copyInviteLink = async () => {
    if (!createdInvite) {
      return;
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(
          createdInvite.telegramLink,
        );
      } else {
        const textArea =
          document.createElement("textarea");

        textArea.value =
          createdInvite.telegramLink;

        textArea.setAttribute(
          "readonly",
          "",
        );

        textArea.style.position = "fixed";
        textArea.style.opacity = "0";

        document.body.appendChild(textArea);
        textArea.select();

        const copied =
          document.execCommand("copy");

        textArea.remove();

        if (!copied) {
          throw new Error(
            "Clipboard operation failed.",
          );
        }
      }

      setInviteCopyStatus("copied");
    } catch {
      setInviteCopyStatus("error");
    }
  };

  const shareInviteNatively = () => {
    if (!createdInvite) {
      return;
    }

    const telegramApp =
      window.Telegram?.WebApp;

    if (
      !telegramApp?.shareMessage ||
      !createdInvite.preparedMessageId
    ) {
      /*
       * Older Telegram clients may not support prepared
       * message sharing. We expose a copy-link fallback
       * only in that case.
       */
      setInviteShareStatus("error");
      return;
    }

    setInviteShareStatus("sharing");
    setInviteCopyStatus("idle");

    telegramApp.shareMessage(
      createdInvite.preparedMessageId,
      (sent) => {
        if (sent) {
          setInviteShareStatus("sent");
          return;
        }

        /*
         * False also covers the user closing Telegram's
         * native picker without sending. That is not an
         * application error.
         */
        setInviteShareStatus("idle");
      },
    );
  };

  const restartPrototype = () => {
    setStep("purpose");
    setSelectedType(null);
    setContext("");
    setSessionTitle("");
    setOrganization("");
    setAgenda("");
    setMeetingDate("");
    setMeetingTime("");
    setDuration("45");
    setExpiryHours("24");
    setRetentionPolicy("expire");
    setCreatedSession(null);
    setSessionCreationError("");
    setIsCreatingSession(false);
    setSessionCreationRequestId(
      createIdempotencyKey(),
    );
    setInviteExpiryHours("168");
    setInviteMaxUses("10");
    setCreatedInvite(null);
    setIsCreatingInvite(false);
    setInviteCreationError("");
    setInviteCopyStatus("idle");
    setInviteShareStatus("idle");
    setInviteCreationRequestId(
      createInviteRequestId(),
    );
  };

  const telegramStartParameter =
    window.Telegram?.WebApp?.initDataUnsafe
      ?.start_param ??
    new URLSearchParams(
      window.location.search,
    ).get("tgWebAppStartParam") ??
    "";

  /*
   * This value is used only to select the invitation UI.
   * The Edge Function independently validates the signed
   * start_param inside raw Telegram initData.
   */
  const isInvitationLaunch =
    /^i1_[A-Za-z0-9_-]{43}$/.test(
      telegramStartParameter,
    );

  if (isInvitationLaunch) {
    return (
      <InviteRsvpView
        initData={
          window.Telegram?.WebApp?.initData ?? ""
        }
        authenticationStatus={
          authenticationStatus
        }
        authenticationError={
          authenticationError
        }
        viewerFirstName={
          verifiedUser?.firstName ?? null
        }
      />
    );
  }

  return (
    <main className="app-shell">
      <section className="hero">
        <div className="brand-mark">S</div>

        <p className="eyebrow">PROJECT SESSION</p>

        <h1>
          Turn any discussion into a focused session.
        </h1>

        <p className="intro">
          Hello, {firstName}. Bring selected people
          into a separate temporary conversation
          without exposing your private chat history.
        </p>
      </section>

      <section
        className={`authentication-banner ${authenticationStatus}`}
      >
        {authenticationStatus === "checking" && (
          <>
            <span>?</span>
            <div>
              <strong>Verifying Telegram identity</strong>
              <small>
                Securely validating this Mini App session.
              </small>
            </div>
          </>
        )}

        {authenticationStatus === "verified" && (
          <>
            <span>?</span>
            <div>
              <strong>
                Verified as {verifiedUser?.firstName}
              </strong>
              <small>
                Telegram identity confirmed securely.
              </small>
            </div>
          </>
        )}

        {authenticationStatus === "preview" && (
          <>
            <span>?</span>
            <div>
              <strong>Browser preview mode</strong>
              <small>
                Open the Mini App through the Telegram bot
                to verify your identity.
              </small>
            </div>
          </>
        )}

        {authenticationStatus === "error" && (
          <>
            <span>!</span>
            <div>
              <strong>Identity verification failed</strong>
              <small>{authenticationError}</small>
            </div>
          </>
        )}
      </section>

      {step === "purpose" && (
        <section className="session-panel">
          <div className="section-heading">
            <span>Step 1 of 4</span>
            <h2>What do you want to start?</h2>
          </div>

          <button
            type="button"
            className={`session-card ${
              selectedType === "professional"
                ? "selected"
                : ""
            }`}
            onClick={() => chooseType("professional")}
          >
            <span className="card-icon professional">
              💼
            </span>

            <span className="card-copy">
              <strong>Professional Meeting</strong>
              <small>
                Agenda, scheduling, decisions,
                assigned tasks and professional reports.
              </small>
            </span>

            <span className="selection-indicator">
              {selectedType === "professional"
                ? "✓"
                : "›"}
            </span>
          </button>

          <button
            type="button"
            className={`session-card ${
              selectedType === "casual"
                ? "selected"
                : ""
            }`}
            onClick={() => chooseType("casual")}
          >
            <span className="card-icon casual">
              💬
            </span>

            <span className="card-copy">
              <strong>Casual Conversation</strong>
              <small>
                A temporary space for friends,
                brainstorming and quick discussions.
              </small>
            </span>

            <span className="selection-indicator">
              {selectedType === "casual"
                ? "✓"
                : "›"}
            </span>
          </button>

          <div className="privacy-note">
            <span>🔒</span>

            <p>
              <strong>
                Your private history stays private.
              </strong>
              Only context that you deliberately choose
              will be shared with invitees.
            </p>
          </div>

          <button
            type="button"
            className="continue-button"
            disabled={!selectedType}
            onClick={continueFromPurpose}
          >
            Continue
          </button>
        </section>
      )}

      {step === "context" && (
        <section className="session-panel">
          <button
            type="button"
            className="back-button"
            onClick={() => setStep("purpose")}
          >
            ← Back
          </button>

          <div className="section-heading context-heading">
            <span>Step 2 of 4</span>
            <h2>Context Capsule</h2>

            <p>
              Give invitees enough information to
              understand the session without sharing
              your private conversation.
            </p>
          </div>

          <div className="selected-mode">
            <span>
              {selectedType === "professional"
                ? "💼"
                : "💬"}
            </span>

            <div>
              <small>Selected session</small>
              <strong>{selectedLabel}</strong>
            </div>
          </div>

          <label
            className="context-label"
            htmlFor="session-context"
          >
            What should invitees know?
          </label>

          <textarea
            id="session-context"
            className="context-input"
            value={context}
            maxLength={500}
            placeholder={
              selectedType === "professional"
                ? "Example: We need to review the project results, agree on the next steps and assign responsibilities."
                : "Example: We are planning where to meet this weekend and want everyone’s opinion."
            }
            onChange={(event) =>
              setContext(event.target.value)
            }
          />

          <div className="character-count">
            <span>Minimum 10 characters</span>
            <span>{context.length}/500</span>
          </div>

          <div className="history-boundary">
            <span className="boundary-icon">🔐</span>

            <div>
              <strong>
                Original conversation not shared
              </strong>

              <p>
                Invitees will see only this Context
                Capsule and messages created inside
                the new temporary session.
              </p>
            </div>
          </div>

          <div className="invite-preview">
            <small>Invitation preview</small>
            <strong>{selectedLabel}</strong>

            <p>
              {context.trim() ||
                "Your approved context will appear here."}
            </p>
          </div>

          <button
            type="button"
            className="continue-button"
            disabled={context.trim().length < 10}
            onClick={continueFromContext}
          >
            Continue to Setup
          </button>
        </section>
      )}

      {step === "setup" && (
        <section className="session-panel">
          <button
            type="button"
            className="back-button"
            onClick={() => setStep("context")}
          >
            ← Back
          </button>

          <div className="section-heading context-heading">
            <span>Step 3 of 4</span>
            <h2>
              {selectedType === "professional"
                ? "Meeting Setup"
                : "Conversation Setup"}
            </h2>

            <p>
              Configure the temporary session before
              inviting participants.
            </p>
          </div>

          <label className="form-label">
            Session title
          </label>

          <input
            className="form-input"
            type="text"
            maxLength={100}
            value={sessionTitle}
            placeholder={
              selectedType === "professional"
                ? "External Validity Review"
                : "Weekend Planning"
            }
            onChange={(event) =>
              setSessionTitle(event.target.value)
            }
          />

          {selectedType === "professional" && (
            <>
              <label className="form-label">
                Organization or team
              </label>

              <input
                className="form-input"
                type="text"
                maxLength={100}
                value={organization}
                placeholder="AISec Research Team"
                onChange={(event) =>
                  setOrganization(event.target.value)
                }
              />

              <label className="form-label">
                Agenda
              </label>

              <textarea
                className="form-textarea"
                value={agenda}
                maxLength={1000}
                placeholder={
                  "1. Review evaluation results\n" +
                  "2. Select additional models\n" +
                  "3. Assign responsibilities"
                }
                onChange={(event) =>
                  setAgenda(event.target.value)
                }
              />

              <div className="two-column-fields">
                <div>
                  <label className="form-label">
                    Date
                  </label>

                  <input
                    className="form-input"
                    type="date"
                    value={meetingDate}
                    onChange={(event) =>
                      setMeetingDate(event.target.value)
                    }
                  />
                </div>

                <div>
                  <label className="form-label">
                    Time
                  </label>

                  <input
                    className="form-input"
                    type="time"
                    value={meetingTime}
                    onChange={(event) =>
                      setMeetingTime(event.target.value)
                    }
                  />
                </div>
              </div>

              <label className="form-label">
                Expected duration
              </label>

              <select
                className="form-input"
                value={duration}
                onChange={(event) =>
                  setDuration(event.target.value)
                }
              >
                <option value="15">15 minutes</option>
                <option value="30">30 minutes</option>
                <option value="45">45 minutes</option>
                <option value="60">1 hour</option>
                <option value="90">1 hour 30 minutes</option>
                <option value="120">2 hours</option>
              </select>
            </>
          )}

          {selectedType === "casual" && (
            <>
              <label className="form-label">
                Session expires after
              </label>

              <select
                className="form-input"
                value={expiryHours}
                onChange={(event) =>
                  setExpiryHours(event.target.value)
                }
              >
                <option value="6">
                  6 hours of inactivity
                </option>

                <option value="12">
                  12 hours of inactivity
                </option>

                <option value="24">
                  24 hours of inactivity
                </option>

                <option value="48">
                  48 hours of inactivity
                </option>

                <option value="168">
                  7 days of inactivity
                </option>
              </select>

              <label className="form-label">
                After the conversation ends
              </label>

              <div className="retention-options">
                <button
                  type="button"
                  className={`retention-card ${
                    retentionPolicy === "expire"
                      ? "active"
                      : ""
                  }`}
                  onClick={() =>
                    setRetentionPolicy("expire")
                  }
                >
                  <strong>Disappear</strong>
                  <small>
                    The session will expire and leave
                    no active group behind.
                  </small>
                </button>

                <button
                  type="button"
                  className={`retention-card ${
                    retentionPolicy === "closed-record"
                      ? "active"
                      : ""
                  }`}
                  onClick={() =>
                    setRetentionPolicy(
                      "closed-record",
                    )
                  }
                >
                  <strong>Closed record</strong>
                  <small>
                    Preserve a read-only copy after
                    the conversation ends.
                  </small>
                </button>
              </div>
            </>
          )}

          <button
            type="button"
            className="continue-button"
            disabled={!canContinueSetup}
            onClick={continueToReview}
          >
            Review Session
          </button>
        </section>
      )}

      {step === "review" && (
        <section className="session-panel">
          <button
            type="button"
            className="back-button"
            onClick={() => setStep("setup")}
          >
            ← Back
          </button>

          <div className="section-heading context-heading">
            <span>Step 4 of 4</span>
            <h2>Review Session</h2>

            <p>
              Check exactly what participants will
              receive before creating the session.
            </p>
          </div>

          <div className="review-card">
            <div className="review-type">
              <span>
                {selectedType === "professional"
                  ? "💼"
                  : "💬"}
              </span>

              <div>
                <small>{selectedLabel}</small>
                <strong>{sessionTitle}</strong>
              </div>
            </div>

            {selectedType === "professional" && (
              <div className="review-details">
                <p>
                  <span>Organization</span>
                  <strong>{organization}</strong>
                </p>

                <p>
                  <span>Date</span>
                  <strong>{meetingDate}</strong>
                </p>

                <p>
                  <span>Time</span>
                  <strong>{meetingTime}</strong>
                </p>

                <p>
                  <span>Duration</span>
                  <strong>{duration} minutes</strong>
                </p>
              </div>
            )}

            {selectedType === "casual" && (
              <div className="review-details">
                <p>
                  <span>Expires after</span>
                  <strong>
                    {expiryHours} hours of inactivity
                  </strong>
                </p>

                <p>
                  <span>Retention</span>
                  <strong>
                    {retentionPolicy === "expire"
                      ? "Disappear"
                      : "Closed read-only record"}
                  </strong>
                </p>
              </div>
            )}

            <div className="review-section">
              <small>Shared context</small>
              <p>{context}</p>
            </div>

            {selectedType === "professional" && (
              <div className="review-section">
                <small>Agenda</small>
                <p className="preserve-lines">
                  {agenda}
                </p>
              </div>
            )}
          </div>

          <div className="history-boundary">
            <span className="boundary-icon">🔐</span>

            <div>
              <strong>
                Private conversation remains sealed
              </strong>

              <p>
                Participants will receive this approved
                information only.
              </p>
            </div>
          </div>

          {sessionCreationError && (
            <div
              className="session-creation-error"
              role="alert"
              aria-live="assertive"
            >
              <strong>Session not created</strong>
              <span>{sessionCreationError}</span>
            </div>
          )}

          <button
            type="button"
            className="continue-button"
            onClick={() => {
              void handleCreateSession();
            }}
            disabled={
              isCreatingSession ||
              authenticationStatus !== "verified"
            }
            aria-busy={isCreatingSession}
          >
            {isCreatingSession
              ? "Creating Secure Draft?"
              : "Create Session Draft"}
          </button>
        </section>
      )}

      {step === "complete" && createdSession && (
        <section className="session-panel complete-panel">
          <div className="success-mark">✓</div>

          <p className="eyebrow">
            SESSION DRAFT CREATED
          </p>

          <h2>{sessionTitle}</h2>

          <p className="complete-description">
            Your {selectedLabel.toLowerCase()} draft
            has been prepared successfully.
          </p>

          <div className="reference-card">
            <small>Draft reference</small>
            <strong>
              {createdSession.referenceCode}
            </strong>
          </div>

          <div className="prototype-warning">
            This draft is stored in Supabase and linked to
            your verified Telegram identity.
          </div>

          <section className="invite-builder">
            <div className="invite-builder-heading">
              <div>
                <small>SECURE INVITATION</small>
                <h3>
                  {createdInvite
                    ? "Invitation ready"
                    : "Invite participants"}
                </h3>
              </div>

              <span className="invite-security-badge">
                Expiring link
              </span>
            </div>

            {!createdInvite && (
              <>
                <p className="invite-builder-description">
                  Generate a private Telegram invitation.
                  The link will stop working after its
                  expiry or participant limit is reached.
                </p>

                <div className="invite-settings-grid">
                  <label>
                    <span>Link expiry</span>

                    <select
                      className="form-input"
                      value={inviteExpiryHours}
                      onChange={(event) =>
                        setInviteExpiryHours(
                          event.target.value,
                        )
                      }
                      disabled={isCreatingInvite}
                    >
                      <option value="24">
                        24 hours
                      </option>
                      <option value="72">
                        3 days
                      </option>
                      <option value="168">
                        7 days
                      </option>
                      <option value="336">
                        14 days
                      </option>
                      <option value="720">
                        30 days
                      </option>
                    </select>
                  </label>

                  <label>
                    <span>Participant limit</span>

                    <select
                      className="form-input"
                      value={inviteMaxUses}
                      onChange={(event) =>
                        setInviteMaxUses(
                          event.target.value,
                        )
                      }
                      disabled={isCreatingInvite}
                    >
                      <option value="1">
                        1 participant
                      </option>
                      <option value="5">
                        5 participants
                      </option>
                      <option value="10">
                        10 participants
                      </option>
                      <option value="25">
                        25 participants
                      </option>
                      <option value="50">
                        50 participants
                      </option>
                      <option value="100">
                        100 participants
                      </option>
                    </select>
                  </label>
                </div>

                {inviteCreationError && (
                  <div
                    className="session-creation-error"
                    role="alert"
                    aria-live="assertive"
                  >
                    <strong>
                      Invitation not created
                    </strong>
                    <span>
                      {inviteCreationError}
                    </span>
                  </div>
                )}

                <button
                  type="button"
                  className="continue-button"
                  onClick={() => {
                    void handleCreateInvite();
                  }}
                  disabled={isCreatingInvite}
                  aria-busy={isCreatingInvite}
                >
                  {isCreatingInvite
                    ? "Generating Secure Link?"
                    : "Generate Invite Link"}
                </button>
              </>
            )}

            {createdInvite && (
              <div
                className="created-invite native-invite-ready"
                aria-live="polite"
              >
                <div className="native-invite-icon">
                  ?
                </div>

                <div className="native-invite-copy">
                  <strong>
                    Ready to invite people
                  </strong>

                  <p>
                    Telegram will open your chats.
                    Choose the person or group where
                    you want to send this invitation.
                  </p>
                </div>

                <div className="invite-metadata">
                  <p>
                    <span>Expires</span>
                    <strong>
                      {new Date(
                        createdInvite.expiresAt,
                      ).toLocaleString()}
                    </strong>
                  </p>

                  <p>
                    <span>Participant limit</span>
                    <strong>
                      {createdInvite.maxUses}
                    </strong>
                  </p>

                  <p>
                    <span>Accepted</span>
                    <strong>
                      {createdInvite.useCount}
                    </strong>
                  </p>

                  <p>
                    <span>Session</span>
                    <strong>
                      {createdInvite.sessionReference}
                    </strong>
                  </p>
                </div>

                {inviteShareStatus === "sent" && (
                  <div
                    className="native-share-success"
                    role="status"
                  >
                    ? Invitation sent through Telegram.
                    You can invite another person too.
                  </div>
                )}

                <button
                  type="button"
                  className="continue-button native-share-button"
                  disabled={
                    inviteShareStatus === "sharing"
                  }
                  aria-busy={
                    inviteShareStatus === "sharing"
                  }
                  onClick={shareInviteNatively}
                >
                  {inviteShareStatus === "sharing"
                    ? "Opening Telegram?"
                    : inviteShareStatus === "sent"
                      ? "Invite More People"
                      : "?? Invite People"}
                </button>

                {inviteShareStatus === "error" && (
                  <div className="native-share-fallback">
                    <p>
                      Native invitation sharing is not
                      available in this Telegram client.
                      You can use the secure link instead.
                    </p>

                    <label className="invite-link-field">
                      <span>
                        Secure invitation link
                      </span>

                      <input
                        type="text"
                        value={
                          createdInvite.telegramLink
                        }
                        readOnly
                        spellCheck={false}
                      />
                    </label>

                    <button
                      type="button"
                      className="invite-secondary-button"
                      onClick={() => {
                        void copyInviteLink();
                      }}
                    >
                      {inviteCopyStatus === "copied"
                        ? "? Link Copied"
                        : "Copy Link"}
                    </button>
                  </div>
                )}

                <p className="invite-sensitive-note">
                  Telegram handles the destination
                  selection. Project Session does not
                  read your private Telegram contact
                  list or chat history.
                </p>
              </div>
            )}
          </section>

          <button
            type="button"
            className="continue-button create-another-button"
            onClick={restartPrototype}
          >
            Create Another Session
          </button>
        </section>
      )}

      <footer>
        Temporary by design · Private by default
      </footer>
    </main>
  );
}

export default App;
