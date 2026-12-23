import { createTransport } from "nodemailer";
import { z } from "zod";

export type ChannelType = "email" | "slack";
export type Message = { subject: string; text: string; link?: string };

/** A failure whose message may be shown to the team. `isFinal` means that trying again cannot help. */
export class DeliveryError extends Error {
  constructor(
    message: string,
    readonly isFinal: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

type Options = {
  /** Where webhooks may point, so that a team cannot make this server call anything else. */
  slackUrl?: string;
  email?: { smtpUrl: string; from: string };
};
export type Messenger = ReturnType<typeof createMessenger>;

const TIMEOUT_MS = 10_000;

export function createMessenger({ slackUrl = "https://hooks.slack.com", email }: Options) {
  const slackOrigin = new URL(slackUrl).origin;
  const transport =
    email && createTransport({ url: email.smtpUrl, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS }, { from: email.from });

  async function sendSlack(webhook: string, { subject, text, link }: Message) {
    const lines = [`*${escapeSlack(subject)}*`, escapeSlack(text), ...(link ? [`<${link}|Open in APIForge>`] : [])];
    let response: Response;
    try {
      response = await fetch(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: lines.join("\n") }),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      // Its own message could contain the webhook, which is a secret.
      throw new DeliveryError("Slack could not be reached", false, { cause: err });
    }
    await response.body?.cancel();
    if (response.ok) return;
    const isTemporary = response.status === 429 || response.status >= 500;
    const hint = isTemporary ? "" : ". Check that the webhook still exists";
    throw new DeliveryError(`Slack answered with ${response.status}${hint}`, !isTemporary);
  }

  async function sendEmail(to: string, { subject, text, link }: Message) {
    if (!transport) throw new DeliveryError("This server has no mail server set up", true);
    try {
      await transport.sendMail({ to, subject, text: link ? `${text}\n\n${link}` : text });
    } catch (err) {
      const { message, responseCode = 0 } = err as Error & { responseCode?: number };
      throw new DeliveryError(`The email could not be sent: ${message}`, responseCode >= 500, { cause: err });
    }
  }

  return {
    canEmail: transport !== undefined,

    isValidTarget(type: ChannelType, target: string) {
      if (type === "email") return z.email().safeParse(target).success;
      const url = URL.parse(target);
      return url !== null && url.origin === slackOrigin && url.pathname.startsWith("/services/") && !url.username && !url.password;
    },

    /** Fails with a DeliveryError. */
    send: (type: ChannelType, target: string, message: Message) => (type === "slack" ? sendSlack(target, message) : sendEmail(target, message)),
  };
}

const escapeSlack = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
