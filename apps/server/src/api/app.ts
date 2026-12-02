import { calendarView } from '../services/calendar-view.js';
import { caseCandidates, dismissCandidate, suggestForCase, suggestForTitle } from '../services/case-suggest.js';
import { listMemories, recall, remember, setReview, updateMemory } from '../services/memory.js';
import { assignCases, leaveCases, CASE_EDGES, createCase, getCase, listCases, rebuildCases, refreshCaseById, setCaseMember, updateCase } from '../services/cases.js';
import { messages } from '../i18n.js';
import { changeMembers, folderView, listTags, TagError, tagPage, updateTag } from '../services/tags.js';
import {
  addMarks,
  addRecording,
  answerQuestion,
  correctUtterance,
  createMeeting,
  deleteMarks,
  deleteVoiceprint,
  getMeeting,
  listQuestions,
  meetingSettings,
  personStatements,
  reviewActionItem,
  setSpeakerRecognition,
} from '../services/meetings.js';
import { setMailClass } from '../services/mail.js';
import { thumbnail } from '../services/thumbs.js';
import {
  addUser,
  changePassword,
  completeSetup,
  createInvite,
  createReset,
  linkInfo,
  listPeople,
  redeemLink,
  updateProfile,
  myPerson,
  setMyPerson,
  sessionAlive,
  login,
  logout,
  MIN_PASSWORD,
  SESSION_COOKIE,
  SESSION_DAYS,
  sessionUser,
  setupRequired,
  type SessionUser,
} from '../services/auth.js';
import { builtinTitle, parseFolderPath, EDGE_KINDS, noteTitle, FIELD_TYPES, KEY_RE, fmtDay, guessMemoryKind, MAIL_CLASSES, RANK_RE, resolveLocale, validTimeZone, type Locale, type PageDoc } from '@zettra/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { pageDoc, registerPageRoutes } from './pages.js';
import { refTitle, savePage } from '../services/pages.js';
import { forwardedClient, limitBodies, securityHeaders } from './http-guards.js';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { Actor, AppContext } from '../context.js';
import { sql } from 'kysely';
import { newId, withTenant } from '../db/db.js';
import { nodeCard } from '../services/node-meta.js';
import { accountUsage, quotaError } from '../services/quota.js';
import { canRelease, exportZip, listQuarantine, purge, quarantineCount, release, rescan, type QuarantineScope } from '../services/quarantine.js';
import { FEATURES, FeatureDisabled, featuresOf, groupNames, requireFeature, type Feature } from '../services/groups.js';
import { createMcpToken, listMcpTokens, revokeMcpToken } from '../services/mcp-tokens.js';
import { dashboard, getLayout, importantMails, recentJobs, setLayout, setNodeState } from '../services/dashboard.js';
import { ingest, reprocess } from '../services/ingest.js';
import {
  addEdge,
  removeUserEdge,
  allExist,
  attachToNote,
  deleteNode,
  restoreNode,
  getNode,
  listNodes,
  listTopics,
  neighbors,
  reviewEdge,
  reviewField,
  reviewQueue,
  tagNode,
  updateNode,
} from '../services/nodes.js';
import { search, suggest } from '../services/search.js';
import {
  applySupertag,
  clearField,
  createSupertag,
  deleteSupertag,
  getSupertag,
  listSupertags,
  nodeSupertags,
  removeSupertag,
  setField,
  supertagInstances,
  SupertagError,
  updateSupertag,
} from '../services/supertags.js';
import { handleMcp } from '../mcp.js';
import { addInk, deleteInk, listInk } from '../services/ink.js';
import { createAdminApi } from './admin.js';
import { accountInput, createAccount, deleteAccount, domainMode, listAccounts, loadAccount, updateAccount } from '../connectors/accounts.js';
import { upcomingEvents } from '../connectors/calendar.js';
import { enqueueSync, reclassifyAfterAccountChange, syncAccount, testConnection } from '../connectors/sync.js';
import { completeGoogleAuth, startGoogleAuth } from '../connectors/google.js';
import { inDomainSql } from '../services/domains.js';
import { ask } from '../services/ask.js';
import { seedDemo } from '../services/demo.js';
import {
  applyLearning,
  chooseDomains,
  completeOnboarding,
  domainIdForKey,
  learningSuggestions,
  listDomains,
  onboardingState,
  reclassifyAll,
  setDomain,
  updateDomainRules,
} from '../services/domains.js';
import { boardTasks, BOARD_STATUSES } from '../services/board.js';
import { LiveHub } from '../services/live.js';
import { streamSSE } from 'hono/streaming';
import { attention, brief, reminderPrefs, setReminderPrefs, cancellationDraft, contracts, createTask, giroCodeSvg, ledger, openTasks, quality, updateTask } from '../services/assistant.js';

const uuid = z.string().uuid();
/** A board position key (packages/core rank.ts). */
const rank = z.string().regex(RANK_RE);
const OAUTH_COOKIE = 'zettra_oauth';

/** Routes behind a group feature (services/groups.ts); one table instead of a check per handler. */
const FEATURE_GATES: Array<[RegExp, Feature]> = [
  [/^\/api\/ask(\/|$)/, 'ask'],
  [/^\/api\/(meetings|speaker-questions|utterances|action-items|settings\/meetings)(\/|$)/, 'meetings'],
  [/^\/api\/people\/[^/]+\/(statements|voiceprint)$/, 'meetings'],
  [/^\/api\/(accounts|oauth\/google)(\/|$)/, 'connectors'],
  [/^\/api\/account\/mcp-tokens(\/|$)/, 'mcp'],
  [/^\/api\/cases(\/|$)/, 'cases'],
  [/^\/api\/memory(\/|$)/, 'memory'],
  [/^\/api\/nodes\/[^/]+\/neighbors$/, 'map'],
  [/^\/api\/demo$/, 'demo'],
];
export const featureFor = (path: string): Feature | undefined => FEATURE_GATES.find(([re]) => re.test(path))?.[1];

/** The language for generated text: the app's explicit choice, else the browser's. */
export const loc = (c: { req: { header: (name: string) => string | undefined }; get?: (k: 'user') => SessionUser | undefined }): Locale =>
  resolveLocale(c.req.header('x-zettra-locale'), c.get?.('user')?.locale, c.req.header('accept-language'));

class HttpError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/** One `bytes=` range (multi-range requests get the whole file, which RFC 9110 allows). */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return undefined;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return 'unsatisfiable';
  return { start, end };
}

/** Content types a browser could execute; served as downloads in a sandbox only. */
const ACTIVE_CONTENT = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|application\/javascript|text\/javascript)/i;

/** First-run setup code: fixed via ZETTRA_SETUP_CODE or random per process, printed to the log. */
let setupCode: string | undefined;
export function firstRunSetupCode(ctx: AppContext): string {
  setupCode ??= ctx.config.ZETTRA_SETUP_CODE ?? randomBytes(6).toString('hex').replace(/(.{4})(.{4})(.{4})/, '$1-$2-$3');
  return setupCode;
}

/**
 * REST API for the product UI. With ZETTRA_AUTH=on (the default) every /api route except health,
 * the auth routes and the token-guarded admin API needs a session; the acting tenant/user comes
 * from the session through an async context, so handlers simply use `actor`.
 */
export function createApi(ctx: AppContext, defaultActor: Actor, live = new LiveHub(ctx.config.DATABASE_URL)): Hono<{ Variables: { user?: SessionUser } }> {
  const app = new Hono<{ Variables: { user?: SessionUser } }>();
  const current = new AsyncLocalStorage<Actor>();
  const actor: Actor = {
    get tenantId() {
      return (current.getStore() ?? defaultActor).tenantId;
    },
    get userId() {
      return (current.getStore() ?? defaultActor).userId;
    },
    get spaceId() {
      return (current.getStore() ?? defaultActor).spaceId;
    },
  };
  const authOn = ctx.config.ZETTRA_AUTH === 'on';
  const secureCookie = (c: { req: { url: string; header: (n: string) => string | undefined } }) =>
    c.req.url.startsWith('https:') || c.req.header('x-forwarded-proto') === 'https' || (ctx.config.PUBLIC_URL ?? '').startsWith('https:');
  const clientIp = (c: Parameters<typeof getConnInfo>[0]) => {
    // Behind reverse proxies every request comes from the proxy; the entry our own proxy
    // appended to X-Forwarded-For names the client (left-most entries are client-chosen).
    const forwarded = forwardedClient(c.req.header('x-forwarded-for'), ctx.config.TRUST_PROXY_HOPS ?? (ctx.config.TRUST_PROXY ? 1 : 0));
    if (forwarded) return forwarded;
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'local';
    }
  };

  app.use('*', securityHeaders(secureCookie));
  app.use('*', limitBodies(ctx.config));

  app.onError((err, c) => {
    if (err instanceof HttpError || err instanceof SupertagError) return c.json({ error: err.message }, err.status);
    // A body that is not JSON (or not a form) is the client's mistake: 400, nothing logged.
    if (err instanceof SyntaxError) return c.json({ error: 'invalid request body' }, 400);
    const breach = quotaError(err);
    if (breach) return c.json({ error: 'quota_exceeded', code: 'quota_exceeded', ...breach }, breach.limit === 'bytes' ? 413 : 409);
    if (err instanceof FeatureDisabled) return c.json({ error: 'feature_disabled', code: 'feature_disabled', feature: err.feature }, 403);
    if (err instanceof HTTPException) return err.getResponse();
    console.error('[api]', err);
    return c.json({ error: 'internal error' }, 500);
  });

  // ---- authentication --------------------------------------------------------------------
  const PUBLIC = new Set(['/api/health', '/api/auth/status', '/api/auth/login', '/api/auth/setup', '/api/auth/logout', '/api/auth/link', '/api/auth/accept']);
  app.use('/api/*', async (c, next) => {
    if (!authOn) return current.run(defaultActor, next);
    const path = c.req.path;
    // Mutating requests must come from this origin (the session cookie is SameSite=Lax as well).
    const origin = c.req.header('origin');
    const originHost = (() => {
      try {
        return origin ? new URL(origin).host : undefined;
      } catch {
        return 'unparsable'; // e.g. "Origin: null" from sandboxed pages — never same-origin
      }
    })();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && origin && originHost !== new URL(c.req.url).host && origin !== ctx.config.PUBLIC_URL) {
      return c.json({ error: 'cross-origin request refused' }, 403);
    }
    const user = await sessionUser(ctx, getCookie(c, SESSION_COOKIE));
    if (user) c.set('user', user);
    // The admin API checks its own bearer token or a super-admin session.
    if (path.startsWith('/api/admin')) return next();
    if (PUBLIC.has(path)) return user ? current.run(user.actor, next) : next();
    if (!user) return c.json({ error: 'unauthorized' }, 401);
    return current.run(user.actor, next);
  });
  // Group features: a disabled one answers 403 feature_disabled (runs inside the actor's context).
  app.use('/api/*', async (c, next) => {
    const feature = featureFor(c.req.path);
    if (feature) await requireFeature(ctx, actor, feature);
    return next();
  });

  /** What the signed-in person may use and how much of their limits is used (UI gating, meter). */
  app.get('/api/account/me', async (c) => {
    const features = await featuresOf(ctx, actor);
    return c.json({ features: FEATURES.filter((f) => features.has(f)), usage: await accountUsage(ctx, actor) });
  });

  /**
   * Live channel (design §10.1): ids and kinds of changes the person may see, as Server-Sent Events.
   * A `: ping` every 25 s keeps proxies from closing it and checks the session without extending
   * it (expired or logged out → the stream ends). A client that does not keep up is dropped; it
   * reconnects and refetches. Errors end the stream silently — no server text reaches the browser.
   */
  app.get('/api/events', (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    const scope = { tenantId: actor.tenantId, userId: actor.userId, session: token };
    let push: (data: string) => void = () => undefined;
    let end: () => void = () => undefined;
    const unsub = live.subscribe(scope, (events) => push(JSON.stringify(events)), () => end());
    if (!unsub) return c.json({ error: 'too many open live streams' }, 429);
    c.header('x-accel-buffering', 'no');
    return streamSSE(c, async (stream) => {
      let inFlight = 0;
      end = () => {
        unsub();
        void stream.close().catch(() => undefined);
      };
      push = (data) => {
        // Writes pile up: the client is stalled. Drop it rather than buffer without end.
        if (inFlight >= 4) return end();
        inFlight++;
        void stream
          .writeSSE({ data })
          .catch(() => end())
          .finally(() => inFlight--);
      };
      stream.onAbort(unsub);
      try {
        await stream.writeSSE({ event: 'ready', data: '' });
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(25_000);
          if (stream.aborted || stream.closed) break;
          if (authOn && !(await sessionAlive(ctx, token))) break;
          await stream.write(': ping\n\n');
        }
      } catch {
        // A failed session check or write: just end the stream (the client reconnects).
      } finally {
        unsub();
      }
    });
  });

  app.get('/api/auth/status', async (c) => {
    const user = c.get('user');
    return c.json({
      authEnabled: authOn,
      setupRequired: authOn ? await setupRequired(ctx) : false,
      user: user ? { email: user.email, displayName: user.displayName, role: user.role, superadmin: user.superadmin, locale: user.locale, timezone: user.timezone, timezoneAuto: user.timezoneAuto, theme: user.theme, onboardedAt: user.onboardedAt, onboardingStep: user.onboardingStep } : null,
    });
  });

  const openSession = (c: Parameters<typeof setCookie>[0], token: string) =>
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: secureCookie(c), path: '/', maxAge: SESSION_DAYS * 86_400 });

  app.post('/api/auth/setup', async (c) => {
    if (!authOn || !(await setupRequired(ctx))) throw new HttpError(404, 'setup is already done');
    const input = parse(
      z.object({ code: z.string().min(1).max(40), email: z.email().max(200), password: z.string().min(MIN_PASSWORD).max(200), displayName: z.string().max(80).optional() }),
      await c.req.json(),
    );
    const a = Buffer.from(input.code.trim().toLowerCase());
    const b = Buffer.from(firstRunSetupCode(ctx).toLowerCase());
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(403, 'wrong setup code');
    if (!(await completeSetup(ctx, defaultActor, input))) throw new HttpError(404, 'setup is already done');
    const r = await login(ctx, { email: input.email, password: input.password, ip: clientIp(c), ...(c.req.header('user-agent') ? { userAgent: c.req.header('user-agent')! } : {}) });
    if ('token' in r) openSession(c, r.token);
    return c.json({ ok: true }, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const input = parse(z.object({ email: z.string().min(1).max(200), password: z.string().min(1).max(200) }), await c.req.json());
    const r = await login(ctx, { email: input.email, password: input.password, ip: clientIp(c), ...(c.req.header('user-agent') ? { userAgent: c.req.header('user-agent')! } : {}) });
    if ('error' in r) return c.json({ error: r.error === 'throttled' ? 'too many attempts, try again later' : 'wrong e-mail or password' }, r.error === 'throttled' ? 429 : 401);
    openSession(c, r.token);
    return c.json({ ok: true });
  });

  app.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      await logout(ctx, token);
      live.closeSession(token);
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  /** The signed-in person's settings (name, language). */
  app.patch('/api/account/profile', async (c) => {
    const user = c.get('user');
    if (!user) throw new HttpError(404, 'login is disabled');
    const input = parse(
      z.object({
        displayName: z.string().max(80).optional(),
        locale: z.enum(['de', 'en']).nullable().optional(),
        timezone: z.string().max(64).refine(validTimeZone, 'unknown time zone').optional(),
        timezoneAuto: z.boolean().optional(),
        theme: z.enum(['dark', 'light', 'system']).optional(),
        onboardingStep: z.string().regex(/^[a-z]{2,20}$/).nullable().optional(),
        onboarded: z.boolean().optional(),
      }),
      await c.req.json(),
    );
    await updateProfile(ctx, user.actor, {
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.locale !== undefined ? { locale: input.locale } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      ...(input.timezoneAuto !== undefined ? { timezoneAuto: input.timezoneAuto } : {}),
      ...(input.theme !== undefined ? { theme: input.theme } : {}),
      ...(input.onboardingStep !== undefined ? { onboardingStep: input.onboardingStep } : {}),
      ...(input.onboarded !== undefined ? { onboarded: input.onboarded } : {}),
    });
    return c.json({ ok: true });
  });

  /** "Das bin ich": the person node that is this account, plus a suggestion to confirm (never auto-set). */
  app.get('/api/account/person', async (c) => c.json(await myPerson(ctx, actor)));
  app.put('/api/account/person', async (c) => {
    const input = parse(z.object({ id: uuid.nullable() }), await c.req.json());
    if (!(await setMyPerson(ctx, actor, input.id))) throw new HttpError(404, 'person not found');
    return c.json(await myPerson(ctx, actor));
  });

  /** Reminder preferences of the person behind the request (also without login: the owner). */
  app.get('/api/account/reminders', async (c) => c.json(await reminderPrefs(ctx, actor)));
  app.put('/api/account/reminders', async (c) => {
    const input = parse(z.object({ days: z.number().int().min(1).max(60).optional(), dailyBrief: z.boolean().optional() }), await c.req.json());
    await setReminderPrefs(ctx, actor, input);
    return c.json(await reminderPrefs(ctx, actor));
  });

  app.post('/api/account/password', async (c) => {
    const user = c.get('user');
    if (!user) throw new HttpError(404, 'login is disabled');
    const input = parse(z.object({ current: z.string().min(1).max(200), next: z.string().min(MIN_PASSWORD).max(200) }), await c.req.json());
    if (!(await changePassword(ctx, user.actor.userId, input.current, input.next))) throw new HttpError(403, 'current password is wrong');
    // The password change ended all sessions — open a fresh one for this browser.
    const r = await login(ctx, { email: user.email, password: input.next, ip: clientIp(c) });
    if ('token' in r) openSession(c, r.token);
    return c.json({ ok: true });
  });

  // ---- invitations and password resets (one-time links; the token travels in the URL fragment) ----
  const linkUrl = (c: { req: { url: string } }, token: string) => `${(ctx.config.PUBLIC_URL ?? new URL(c.req.url).origin).replace(/\/$/, '')}/accept#token=${token}`;
  const owner = (c: { get: (k: 'user') => SessionUser | undefined }) => {
    const user = c.get('user');
    if (!user || user.role !== 'owner') throw new HttpError(403, 'only owners can manage people');
    return user;
  };

  /** Tenant-wide settings and other people's files: owners (and super admins); everyone without login. */
  const isAdmin = (c: { get: (k: 'user') => SessionUser | undefined }) => !authOn || c.get('user')?.role === 'owner' || !!c.get('user')?.superadmin;
  const admin = (c: { get: (k: 'user') => SessionUser | undefined }) => {
    if (!isAdmin(c)) throw new HttpError(403, 'only an owner can change this');
  };
  /** A file's own person or an owner may change its processing; the node must exist. */
  const ownFileOrAdmin = async (c: { get: (k: 'user') => SessionUser | undefined }, id: string) => {
    const node = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select(['owner_id', 'security']).where('id', '=', id).executeTakeFirst());
    if (!node) throw new HttpError(404, 'node not found');
    if (node.owner_id && node.owner_id !== actor.userId && !isAdmin(c)) throw new HttpError(403, 'only its owner or an owner of the account can change this file');
    return node;
  };

  app.get('/api/account/people', async (c) => c.json(await listPeople(ctx, owner(c).actor)));
  app.get('/api/account/groups', async (c) => c.json(await groupNames(ctx, owner(c).actor)));
  // Personal MCP tokens (gated by the `mcp` feature above): an agent acts as exactly this person.
  app.get('/api/account/mcp-tokens', async (c) => c.json(await listMcpTokens(ctx, actor)));
  app.post('/api/account/mcp-tokens', async (c) => {
    const input = parse(z.object({ name: z.string().max(60).default('') }), await c.req.json().catch(() => ({})));
    return c.json(await createMcpToken(ctx, actor, input.name), 201);
  });
  app.delete('/api/account/mcp-tokens/:id', async (c) => {
    if (!(await revokeMcpToken(ctx, actor, c.req.param('id')))) throw new HttpError(404, 'token not found');
    return c.json({ ok: true });
  });
  app.post('/api/account/invites', async (c) => {
    const user = owner(c);
    const input = parse(z.object({ email: z.email().max(200), role: z.enum(['owner', 'member']).default('member'), displayName: z.string().max(80).optional(), groupId: uuid.optional() }), await c.req.json());
    if (input.groupId && !(await groupNames(ctx, user.actor)).groups.some((g) => g.id === input.groupId)) throw new HttpError(400, 'unknown group');
    const r = await createInvite(ctx, user.actor, { email: input.email, role: input.role, ...(input.displayName ? { displayName: input.displayName } : {}), ...(input.groupId ? { groupId: input.groupId } : {}) });
    if (!r) throw new HttpError(400, 'e-mail is already in use');
    return c.json({ link: linkUrl(c, r.token), expiresAt: r.expiresAt }, 201);
  });
  app.post('/api/account/users/:id/reset', async (c) => {
    const user = owner(c);
    const r = await createReset(ctx, user.actor.tenantId, parse(uuid, c.req.param('id')), user.actor.userId, { userId: user.actor.userId, superadmin: user.superadmin });
    if (r === 'forbidden') throw new HttpError(403, 'only a super admin can reset an owner or super admin');
    if (!r) throw new HttpError(404, 'user not found');
    return c.json({ link: linkUrl(c, r.token), expiresAt: r.expiresAt }, 201);
  });
  app.post('/api/auth/link', async (c) => {
    const input = parse(z.object({ token: z.string().min(10).max(200) }), await c.req.json());
    const info = await linkInfo(ctx, input.token);
    if (!info) throw new HttpError(404, 'link is invalid or expired');
    return c.json(info);
  });
  app.post('/api/auth/accept', async (c) => {
    const input = parse(z.object({ token: z.string().min(10).max(200), password: z.string().min(MIN_PASSWORD).max(200), displayName: z.string().max(80).optional() }), await c.req.json());
    const email = await redeemLink(ctx, input.token, input.password, input.displayName);
    if (!email) throw new HttpError(404, 'link is invalid or expired');
    const r = await login(ctx, { email, password: input.password, ip: clientIp(c), ...(c.req.header('user-agent') ? { userAgent: c.req.header('user-agent')! } : {}) });
    if ('token' in r) openSession(c, r.token);
    return c.json({ ok: true, email });
  });

  app.post('/api/account/users', async (c) => {
    const user = c.get('user');
    if (!user || user.role !== 'owner') throw new HttpError(403, 'only owners can add users');
    const input = parse(
      z.object({ email: z.email().max(200), password: z.string().min(MIN_PASSWORD).max(200), displayName: z.string().max(80).optional(), role: z.enum(['owner', 'member']).default('member'), groupId: uuid.optional() }),
      await c.req.json(),
    );
    if (input.groupId && !(await groupNames(ctx, user.actor)).groups.some((g) => g.id === input.groupId)) throw new HttpError(400, 'unknown group');
    const id = await addUser(ctx, user.actor, { email: input.email, password: input.password, role: input.role, ...(input.displayName ? { displayName: input.displayName } : {}), ...(input.groupId ? { groupId: input.groupId } : {}) });
    if (!id) throw new HttpError(400, 'e-mail is already in use');
    return c.json({ id }, 201);
  });

  app.get('/api/health', async (c) => {
    await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('id').limit(1).execute());
    return c.json({ ok: true, role: ctx.config.ROLE });
  });

  app.get('/api/dashboard', async (c) => c.json(await dashboard(ctx, actor)));
  /** The person's card layout on the Zia page (null = default). */
  const cardIds = z.array(z.string().regex(/^[a-z][a-z-]{0,39}$/)).max(40);
  app.get('/api/dashboard/layout', async (c) => c.json({ layout: await getLayout(ctx, actor) }));
  app.put('/api/dashboard/layout', async (c) => {
    const input = parse(z.object({ layout: z.object({ order: cardIds, hidden: cardIds, collapsed: cardIds }).nullable() }), await c.req.json());
    await setLayout(ctx, actor, input.layout);
    return c.json({ layout: input.layout });
  });

  // ---- Super admin (platform operator) -------------------------------------------------------
  app.route('/api/admin', createAdminApi(ctx));

  // ---- MCP (agents) ------------------------------------------------------------------------
  app.all('/mcp', (c) => handleMcp(ctx, actor, c.req.raw));

  // ---- Zia ------------------------------------------------------------------------------
  const domainOf = async (key: string | undefined) =>
    key && key !== 'all' ? withTenant(ctx.db, actor, (tx) => domainIdForKey(tx, key)) : undefined;

  app.post('/api/ask', async (c) => {
    const input = parse(z.object({ question: z.string().min(2).max(1000), domain: z.string().max(60).optional() }), await c.req.json());
    return c.json(await ask(ctx, actor, input.question, await domainOf(input.domain), loc(c)));
  });
  app.get('/api/attention', async (c) => c.json(await attention(ctx, actor, await domainOf(c.req.query('domain')), loc(c))));
  app.get('/api/brief', async (c) => c.json(await brief(ctx, actor, await domainOf(c.req.query('domain')), loc(c))));
  app.get('/api/mails/important', async (c) => c.json(await importantMails(ctx, actor, await domainOf(c.req.query('domain')))));
  /** Per-user read / done state of a node (another user's state is never touched). */
  app.put('/api/nodes/:id/state', async (c) => {
    const input = parse(z.object({ seen: z.boolean().optional(), done: z.boolean().optional(), pinned: z.boolean().optional() }), await c.req.json());
    const patch = {
      ...(input.seen !== undefined ? { seen: input.seen } : {}),
      ...(input.done !== undefined ? { done: input.done } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    };
    if (!(await setNodeState(ctx, actor, parse(uuid, c.req.param('id')), patch))) throw new HttpError(404, 'node not found');
    return c.json({ ok: true });
  });
  /** A task the user creates by hand, e.g. from a mail on the dashboard. */
  app.post('/api/tasks', async (c) => {
    const input = parse(
      z.object({
        title: z.string().trim().min(1).max(300),
        due: z.iso.date().optional(),
        forNode: uuid.optional(),
        // Created straight into a board column.
        status: z.enum(['backlog', 'todo', 'doing']).optional(),
        rank: rank.optional(),
        domain: z.string().max(60).optional(),
      }),
      await c.req.json(),
    );
    const id = await createTask(ctx, actor, { title: input.title, due: input.due, forNode: input.forNode, origin: 'user', status: input.status, rank: input.rank, domainId: await domainOf(input.domain) });
    if (!id) throw new HttpError(404, 'node not found');
    return c.json({ id }, 201);
  });
  app.get('/api/tasks', async (c) => {
    // `for` + `scope`: the editor's "Offene Aufgaben" block (this note's tasks, or also its links').
    const q = parse(z.object({ for: uuid.optional(), scope: z.enum(['note', 'linked']).optional() }), { for: c.req.query('for'), scope: c.req.query('scope') });
    const about = q.for ? { nodeId: q.for, linked: q.scope === 'linked' } : undefined;
    return c.json(await openTasks(ctx, actor, undefined, await domainOf(c.req.query('domain')), loc(c), undefined, about));
  });
  /** The Kanban board: open tasks by column and place, plus the recently done (`done=all`: every done one). */
  app.get('/api/board', async (c) =>
    c.json(await boardTasks(ctx, actor, { doneDays: c.req.query('done') === 'all' ? null : 14, domainId: await domainOf(c.req.query('domain')), locale: loc(c) })),
  );
  app.patch('/api/tasks/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const patch = parse(
      z.object({
        done: z.boolean().optional(),
        dismissed: z.boolean().optional(),
        snoozeDays: z.number().int().min(1).max(365).optional(),
        title: z.string().max(300).optional(),
        due: z.iso.date().nullable().optional(),
        status: z.enum(BOARD_STATUSES).optional(),
        rank: rank.optional(),
      }),
      await c.req.json(),
    );
    const clean = {
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.rank !== undefined ? { rank: patch.rank } : {}),
      ...(patch.done !== undefined ? { done: patch.done } : {}),
      ...(patch.dismissed !== undefined ? { dismissed: patch.dismissed } : {}),
      ...(patch.snoozeDays !== undefined ? { snoozeDays: patch.snoozeDays } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.due !== undefined ? { due: patch.due } : {}),
    };
    if ((await updateTask(ctx, actor, id, clean)) !== true) throw new HttpError(404, 'task not found');
    return c.json({ ok: true });
  });
  app.get('/api/ledger', async (c) => c.json(await ledger(ctx, actor, await domainOf(c.req.query('domain')))));
  app.get('/api/contracts', async (c) => c.json(await contracts(ctx, actor, await domainOf(c.req.query('domain')))));
  app.get('/api/insights/quality', async (c) => c.json(await quality(ctx, actor)));
  app.get('/api/nodes/:id/girocode.svg', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const svg = await giroCodeSvg(ctx, actor, id).catch((err: Error) => {
      throw new HttpError(400, err.message);
    });
    if (!svg) throw new HttpError(404, 'no IBAN on this document');
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
  });
  app.get('/api/nodes/:id/cancellation', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const letter = await cancellationDraft(ctx, actor, id);
    if (!letter) throw new HttpError(404, 'node not found');
    return c.json({ letter });
  });

  /** The watched folder inbox (INBOX_DIR): whether files wait for room or fail, for Verbindungen. */
  app.get('/api/folder-watch', async (c) => {
    const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirst();
    const status = (t?.settings as { folderWatch?: object } | undefined)?.folderWatch ?? { blocked: null, waiting: 0, failing: 0 };
    return c.json({ enabled: !!ctx.config.INBOX_DIR, ...status });
  });

  // ---- Connections (admin): mail + calendar accounts ----------------------------------------
  app.get('/api/accounts', async (c) => c.json(await listAccounts(ctx, actor)));
  app.post('/api/accounts', async (c) => {
    const input = parse(accountInput, await c.req.json());
    const account = await createAccount(ctx, actor, input);
    await enqueueSync(ctx, actor, account.id);
    return c.json(account, 201);
  });
  // Google (Gmail + Calendar API): OAuth start → Google consent → callback creates the account.
  app.get('/api/oauth/google/status', (c) => c.json({ configured: !!ctx.platform.googleClient() }));
  app.post('/api/oauth/google/start', async (c) => {
    const input = parse(
      z.object({
        mail: z.boolean().default(true),
        calendar: z.boolean().default(true),
        domain: z.string().max(60).optional(),
        domainMode: domainMode.optional(),
        name: z.string().max(80).optional(),
        sinceDays: z.number().int().min(1).max(3650).optional(),
      }),
      await c.req.json(),
    );
    try {
      const { url, state } = startGoogleAuth(ctx, actor, input);
      // The state is bound to this browser: the callback must come back with this cookie.
      setCookie(c, OAUTH_COOKIE, state, { httpOnly: true, sameSite: 'Lax', secure: secureCookie(c), path: '/api/oauth/google', maxAge: 600 });
      return c.json({ url });
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  });
  app.get('/api/oauth/google/callback', async (c) => {
    const error = c.req.query('error');
    if (error) return c.redirect(`/connections?google=error&message=${encodeURIComponent(error)}`);
    const state = c.req.query('state') ?? '';
    const bound = getCookie(c, OAUTH_COOKIE) ?? '';
    deleteCookie(c, OAUTH_COOKIE, { path: '/api/oauth/google' });
    try {
      if (!state || bound.length !== state.length || !timingSafeEqual(Buffer.from(bound), Buffer.from(state))) throw new Error('Anmeldung gehört zu einer anderen Sitzung – bitte erneut verbinden');
      const r = await completeGoogleAuth(ctx, c.req.query('code') ?? '', state, actor);
      await enqueueSync(ctx, r.actor, r.accountId);
      return c.redirect('/connections?google=connected');
    } catch (err) {
      return c.redirect(`/connections?google=error&message=${encodeURIComponent((err as Error).message)}`);
    }
  });

  app.post('/api/accounts/test', async (c) => {
    const input = parse(z.object({ kind: z.enum(['imap', 'ics', 'caldav']), config: z.record(z.string(), z.unknown()), password: z.string().max(500).optional() }), await c.req.json());
    return c.json(await testConnection({ kind: input.kind, config: input.config, ...(input.password ? { password: input.password } : {}) }));
  });
  /** Admin rights of the signed-in person: tenant owner or super admin (everyone without login). */
  const quarantineScope = (c: { get: (k: 'user') => SessionUser | undefined }): QuarantineScope => {
    const user = c.get('user');
    if (!authOn || !user) return { admin: true, superadmin: true }; // single user without login
    return { admin: user.role === 'owner' || user.superadmin, superadmin: user.superadmin };
  };
  /** A tenant-shared account is everyone's: only an owner deletes it (unsharing: see updateAccount). */
  const sharedAccountGuard = async (c: { get: (k: 'user') => SessionUser | undefined }, id: string) => {
    const account = await loadAccount(ctx, actor, id);
    if (!account) throw new HttpError(404, 'account not found');
    if (account.owner_id === null && !isAdmin(c)) throw new HttpError(403, 'only an owner can delete a shared account');
  };
  app.patch('/api/accounts/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const patch = parse(
      z.object({
        name: z.string().min(1).max(80).optional(),
        domain: z.string().max(60).nullable().optional(),
        domains: z.array(z.string().max(60)).max(10).optional(),
        domainMode: domainMode.optional(),
        enabled: z.boolean().optional(),
        password: z.string().min(1).max(500).optional(),
        folders: z.array(z.string().min(1).max(200)).max(20).optional(),
        shared: z.boolean().optional(),
      }),
      await c.req.json(),
    );
    const ok = await updateAccount(ctx, actor, id, {
      ...(patch.shared !== undefined ? { shared: patch.shared } : {}),
      ...(patch.name ? { name: patch.name } : {}),
      ...(patch.domain !== undefined ? { domain: patch.domain } : {}),
      ...(patch.domains !== undefined ? { domains: patch.domains } : {}),
      ...(patch.domainMode ? { domainMode: patch.domainMode } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.password ? { password: patch.password } : {}),
      ...(patch.folders ? { config: { folders: patch.folders } } : {}),
    }, quarantineScope(c).admin);
    if (!ok) throw new HttpError(404, 'account not found');
    if (ok === 'forbidden') throw new HttpError(403, 'only whoever shared this account, or an admin, can make it personal');
    const reclassified = patch.domain !== undefined || patch.domains !== undefined || patch.domainMode ? (await reclassifyAfterAccountChange(ctx, actor)).reclassified : 0;
    return c.json({ ok: true, reclassified });
  });
  app.delete('/api/accounts/:id', async (c) => {
    await sharedAccountGuard(c, parse(uuid, c.req.param('id')));
    if (!(await deleteAccount(ctx, actor, parse(uuid, c.req.param('id'))))) throw new HttpError(404, 'account not found');
    return c.json({ ok: true });
  });
  app.post('/api/accounts/:id/sync', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    // ?wait=1 runs inline (admin "Jetzt synchronisieren" with immediate result), else queued.
    if (c.req.query('wait') === '1') {
      try {
        return c.json(await syncAccount(ctx, actor, id));
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
    }
    if (!(await loadAccount(ctx, actor, id))) throw new HttpError(404, 'account not found');
    await enqueueSync(ctx, actor, id);
    return c.json({ queued: true }, 202);
  });

  // ---- Events ------------------------------------------------------------------------------
  app.get('/api/calendar', async (c) => {
    const q = parse(z.object({ from: z.iso.date(), to: z.iso.date(), domain: z.string().optional() }), c.req.query());
    if (q.to < q.from) throw new HttpError(400, 'to must not be before from');
    if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > 400) throw new HttpError(400, 'range too large (max 400 days)');
    return c.json(await calendarView(ctx, actor, q.from, q.to, await domainOf(q.domain), loc(c)));
  });
  app.get('/api/events/upcoming', async (c) => {
    const days = parse(z.coerce.number().int().min(1).max(60).default(7), c.req.query('days'));
    const domainId = await domainOf(c.req.query('domain'));
    return c.json(await upcomingEvents(ctx, actor, days, domainId ? (a) => inDomainSql(a, domainId) : undefined));
  });
  app.post('/api/events/:id/note', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ text: z.string().min(1).max(200_000), title: z.string().max(300).optional() }), await c.req.json());
    const event = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select(['title']).where('id', '=', id).where('type', '=', 'event').executeTakeFirst());
    if (!event) throw new HttpError(404, 'event not found');
    const r = await ingest(ctx, actor, {
      bytes: new TextEncoder().encode(input.text),
      filename: 'note.md',
      mime: 'text/markdown',
      source: 'note',
      type: 'note',
      title: input.title ?? messages(loc(c)).notesFor(event.title ?? messages(loc(c)).event()),
      link: { nodeId: id, kind: 'notes_of' },
    });
    return c.json(r, 201);
  });

  // ---- Domains + onboarding ----------------------------------------------------------------
  app.get('/api/domains', async (c) => {
    const l = loc(c);
    return c.json((await listDomains(ctx, actor)).map((d) => ({ ...d, title: builtinTitle(d.key, d.title, l) ?? d.title })));
  });
  app.get('/api/domains/suggestions', async (c) => c.json(await learningSuggestions(ctx, actor)));
  app.post('/api/domains/choose', async (c) => {
    admin(c);
    const input = parse(z.object({ keys: z.array(z.string().max(60)).max(20), newTitles: z.array(z.string().min(1).max(40)).max(10).default([]) }), await c.req.json());
    return c.json(await chooseDomains(ctx, actor, input.keys, input.newTitles));
  });
  app.post('/api/domains/learn', async (c) => {
    admin(c);
    const input = parse(
      z.object({ assignments: z.array(z.object({ kind: z.enum(['email_domain', 'org', 'person', 'tag']), ref: z.string().max(200), domain: z.string().max(60) })).max(500) }),
      await c.req.json(),
    );
    return c.json(await applyLearning(ctx, actor, input.assignments));
  });
  app.post('/api/domains/reclassify', async (c) => {
    admin(c);
    return c.json(await reclassifyAll(ctx, actor));
  });
  app.patch('/api/domains/:key/rules', async (c) => {
    admin(c);
    const rules = parse(
      z.object({ emailDomains: z.array(z.string().max(200)).max(200).optional(), keywords: z.array(z.string().max(100)).max(200).optional(), entities: z.array(uuid).max(500).optional() }),
      await c.req.json(),
    );
    const clean = {
      ...(rules.emailDomains ? { emailDomains: rules.emailDomains } : {}),
      ...(rules.keywords ? { keywords: rules.keywords } : {}),
      ...(rules.entities ? { entities: rules.entities } : {}),
    };
    if (!(await updateDomainRules(ctx, actor, c.req.param('key'), clean))) throw new HttpError(404, 'domain not found');
    return c.json({ ok: true });
  });
  app.post('/api/nodes/:id/domain', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ domain: z.string().max(60) }), await c.req.json());
    const r = await setDomain(ctx, actor, id, input.domain);
    if (!r) throw new HttpError(404, 'unknown domain');
    return c.json(r);
  });
  app.get('/api/onboarding', async (c) => c.json(await onboardingState(ctx, actor)));
  app.post('/api/onboarding/complete', async (c) => {
    await completeOnboarding(ctx, actor);
    return c.json({ ok: true });
  });

  // ---- Setup assistant: AI status and demo data ----------------------------------------------
  // Operators are super admins, or everyone when login is off (as in the UI).
  const operator = (c: { get: (k: 'user') => SessionUser | undefined }) => {
    if (authOn && !c.get('user')?.superadmin) throw new HttpError(403, 'only a super admin can change this');
  };
  /** Where Zia's language model runs and the tenant's privacy policy (read-only for everyone). */
  app.get('/api/ai', (c) =>
    c.json({
      policy: ctx.platform.policyFor(actor.tenantId),
      local: ctx.router.describe('llm'),
      cloudReady: ctx.platform.cloudReady(),
      canChange: !authOn || !!c.get('user')?.superadmin,
    }),
  );
  /** The tenant's privacy policy; the router enforces it on every call (invariant 8). */
  app.put('/api/ai/policy', async (c) => {
    operator(c);
    const input = parse(z.object({ policy: z.enum(['local_only', 'cloud_allowed']) }), await c.req.json());
    await ctx.platform.updateTenant(actor.tenantId, { policy: input.policy });
    return c.json({ policy: ctx.platform.policyFor(actor.tenantId) });
  });
  /** Example letters and mails for this tenant (once), processed right away. */
  app.post('/api/demo', async (c) => {
    operator(c);
    return c.json(await seedDemo(ctx, actor));
  });

  // ---- Briefkasten ------------------------------------------------------------------------
  app.post('/api/inbox', async (c) => {
    const body = await c.req.parseBody({ all: true });
    const raw = body.file ?? body.files;
    const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f !== 'string');
    if (files.length === 0) throw new HttpError(400, 'no files in field "file"');
    // Drop targets (drag & drop): optional link to an existing node, a life domain and/or a tag.
    const field = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined);
    const target = parse(
      z.object({
        linkTo: uuid.optional(),
        linkKind: z.enum(['related', 'notes_of', 'attachment_of', 'about_topic', 'tagged_with', 'part_of', 'in_case', 'follows_up', 'invoice_for']).optional(),
        domain: z.string().max(60).optional(),
        tag: z.string().min(1).max(60).optional(),
      }),
      { linkTo: field('linkTo'), linkKind: field('linkKind'), domain: field('domain'), tag: field('tag') },
    );
    if (target.linkTo) {
      const exists = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('id').where('id', '=', target.linkTo!).where('deleted_at', 'is', null).executeTakeFirst());
      if (!exists) throw new HttpError(404, 'linkTo node not found');
    }
    const max = ctx.config.MAX_UPLOAD_MB * 1024 * 1024;
    const results = [];
    for (const f of files) {
      if (f.size > max) throw new HttpError(413, `${f.name} exceeds ${ctx.config.MAX_UPLOAD_MB} MB`);
      const bytes = new Uint8Array(await f.arrayBuffer());
      const r = await ingest(ctx, actor, { bytes, filename: f.name, mime: f.type || undefined, source: 'upload' });
      if (target.linkTo && target.linkTo !== r.nodeId) await addEdge(ctx, actor, r.nodeId, target.linkTo, target.linkKind ?? 'related');
      if (target.domain && !(await setDomain(ctx, actor, r.nodeId, target.domain))) throw new HttpError(400, 'unknown domain');
      if (target.tag) await tagNode(ctx, actor, r.nodeId, target.tag);
      results.push({ filename: f.name, ...r });
    }
    return c.json({ results }, 201);
  });

  /** A quick note, optionally with files uploaded beforehand (`attachments`): one capture. */
  app.post('/api/inbox/note', async (c) => {
    const input = parse(
      z.object({ text: z.string().min(1).max(1_000_000), title: z.string().max(300).optional(), attachments: z.array(uuid).max(50).optional(), doc: pageDoc.optional() }),
      await c.req.json(),
    );
    if (input.attachments && !(await allExist(ctx, actor, input.attachments))) throw new HttpError(404, 'attachment not found');
    const bytes = new TextEncoder().encode(input.text);
    const r = await ingest(ctx, actor, {
      bytes,
      filename: 'note.md',
      mime: 'text/markdown',
      source: 'note',
      type: 'note',
      ...(input.title ? { title: input.title } : { provisionalTitle: noteTitle(input.text) }),
    });
    // The same text again is the existing note (dedupe); the files join that one.
    if (input.attachments) await attachToNote(ctx, actor, r.nodeId, input.attachments);
    // Rich text from the quick note's editor becomes the new note's page: mentions turn into
    // links, to-dos into tasks (same path as the editor). A duplicate keeps its own page.
    if (input.doc && !r.duplicate) await savePage(ctx, actor, r.nodeId, { doc: input.doc as PageDoc, baseVersion: 0 });
    return c.json(r, 201);
  });

  registerPageRoutes(app, ctx, actor);

  // ---- Quarantine: blocked files, why, and what to do with them ------------------------------

  app.get('/api/quarantine', async (c) => {
    const scope = quarantineScope(c);
    return c.json({ admin: scope.admin, items: await listQuarantine(ctx, actor, scope) });
  });
  app.get('/api/quarantine/count', async (c) => c.json({ count: await quarantineCount(ctx, actor, quarantineScope(c)) }));
  app.post('/api/quarantine/:id/rescan', async (c) => {
    const r = await rescan(ctx, actor, quarantineScope(c), parse(uuid, c.req.param('id')));
    if (!r) throw new HttpError(404, 'not in quarantine');
    return c.json(r);
  });
  app.post('/api/quarantine/:id/release', async (c) => {
    parse(z.object({ confirm: z.literal(true) }), await c.req.json());
    const r = await release(ctx, actor, quarantineScope(c), parse(uuid, c.req.param('id')));
    if (r === 'not_found') throw new HttpError(404, 'not in quarantine');
    if (r === 'forbidden') throw new HttpError(403, 'only an admin (a virus signature: a super admin) can release this file');
    return c.json({ ok: true });
  });
  // Password ZIP for admins; the password travels in a header (shown once, never stored).
  app.post('/api/quarantine/:id/zip', async (c) => {
    const r = await exportZip(ctx, actor, quarantineScope(c), parse(uuid, c.req.param('id')));
    if (r === 'not_found') throw new HttpError(404, 'not in quarantine');
    if (r === 'forbidden') throw new HttpError(403, 'only an admin can download blocked files');
    return new Response(new Uint8Array(r.zip), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.filename)}`,
        'x-zip-password': r.password,
        'cache-control': 'no-store',
      },
    });
  });
  app.delete('/api/quarantine/:id', async (c) => {
    parse(z.object({ confirm: z.literal(true) }), await c.req.json());
    if (!(await purge(ctx, actor, quarantineScope(c), parse(uuid, c.req.param('id'))))) throw new HttpError(404, 'not in quarantine');
    return c.json({ ok: true });
  });

  // ---- Nodes -----------------------------------------------------------------------------
  app.get('/api/nodes', async (c) => {
    const q = parse(
      z.object({
        type: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        before: z.string().datetime().optional(),
        status: z.string().optional(),
        mailClass: z.enum(MAIL_CLASSES).optional(),
        security: z.enum(['clean', 'suspicious', 'quarantined', 'released', 'unscanned']).optional(),
        includeSpam: z.enum(['1', 'true']).optional(),
      }),
      c.req.query(),
    );
    return c.json(
      await listNodes(ctx, actor, {
        ...(q.mailClass ? { mailClass: q.mailClass } : {}),
        ...(q.security ? { security: q.security } : {}),
        ...(q.includeSpam ? { includeSpam: true } : {}),
        ...(q.type ? { types: q.type.split(',') } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
        ...(q.before ? { before: q.before } : {}),
        ...(q.status ? { status: q.status } : {}),
      }),
    );
  });

  /** Counts for the inbox class filter (one grouped query over the typed columns). */
  app.get('/api/nodes/counts', async (c) => {
    const types = (c.req.query('type') ?? 'document,note,email').split(',').filter(Boolean);
    const row = await withTenant(ctx.db, actor, async (tx) =>
      (
        await sql<{ all: number; normal: number; bulk: number; spam: number; quarantined: number }>`
          select count(*) filter (where mail_class is distinct from 'spam')::int as all,
                 count(*) filter (where mail_class = 'normal')::int as normal,
                 count(*) filter (where mail_class = 'bulk')::int as bulk,
                 count(*) filter (where mail_class = 'spam')::int as spam,
                 count(*) filter (where security = 'quarantined')::int as quarantined
          from node where deleted_at is null and type = any(${types}::text[])`.execute(tx)
      ).rows[0]!,
    );
    return c.json(row);
  });

  /**
   * Live titles of the nodes a page mentions (`?ids=a,b`), batched by the editor. RLS decides: a
   * node the viewer cannot see (or a deleted one) is simply missing, so its new title never leaks.
   */
  app.get('/api/nodes/refs', async (c) => {
    const ids = parse(z.array(uuid).max(200), (c.req.query('ids') ?? '').split(',').filter(Boolean));
    if (!ids.length) return c.json([]);
    const rows = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select(['id', 'type', 'title', 'props']).where('id', 'in', ids).where('deleted_at', 'is', null).execute());
    const l = loc(c);
    return c.json(rows.map((r) => ({ id: r.id, type: r.type, title: refTitle(r, l) })));
  });

  /** The live card of a node embedded in a note: title, type, typed facts, thumbnail flag, excerpt. */
  app.get('/api/nodes/:id/card', async (c) => {
    const card = await withTenant(ctx.db, actor, (tx) => nodeCard(tx, parse(uuid, c.req.param('id'))));
    if (!card) throw new HttpError(404, 'node not found');
    return c.json(card);
  });

  app.get('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const node = await getNode(ctx, actor, id);
    if (!node) throw new HttpError(404, 'node not found');
    return c.json(node);
  });

  app.patch('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const patch = parse(
      z.object({
        title: z.string().max(300).optional(),
        summary: z.string().max(5000).optional(),
        occurredAt: z.string().datetime({ offset: true }).nullable().optional(),
      }),
      await c.req.json(),
    );
    const clean = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.occurredAt !== undefined ? { occurredAt: patch.occurredAt } : {}),
    };
    if (!(await updateNode(ctx, actor, id, clean))) throw new HttpError(404, 'node not found');
    return c.json({ ok: true });
  });

  app.delete('/api/nodes/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    if (!(await deleteNode(ctx, actor, id))) throw new HttpError(404, 'node not found');
    return c.json({ ok: true });
  });
  app.post('/api/nodes/:id/restore', async (c) => {
    if (!(await restoreNode(ctx, actor, parse(uuid, c.req.param('id'))))) throw new HttpError(404, 'nothing to restore');
    return c.json({ ok: true });
  });

  app.post('/api/nodes/:id/reprocess', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    // A blocked file is re-checked through the quarantine (rescan), with its rules — never here.
    if ((await ownFileOrAdmin(c, id)).security === 'quarantined') throw new HttpError(409, 'file is quarantined — use the quarantine rescan');
    await reprocess(ctx, actor, id);
    return c.json({ ok: true }, 202);
  });

  app.get('/api/nodes/:id/file', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const node = await withTenant(ctx.db, actor, (tx) =>
      tx.selectFrom('node').select(['blob_sha256', 'mime', 'original_name', 'security']).where('id', '=', id).executeTakeFirst(),
    );
    if (!node?.blob_sha256) throw new HttpError(404, 'no file');
    // Quarantined files are only handed out on explicit request, and then always as a download.
    // A blocked file is not served; only an admin may still fetch it, explicitly (forensics).
    if (node.security === 'quarantined' && (c.req.query('confirm') !== 'quarantined' || !quarantineScope(c).admin)) throw new HttpError(403, 'file is quarantined');
    const bytes = await ctx.blobs.get(node.blob_sha256);
    const risky = node.security === 'quarantined' || node.security === 'suspicious' || node.security === 'unscanned' || node.security === 'released';
    const mime = risky ? 'application/octet-stream' : (node.mime ?? 'application/octet-stream');
    const active = risky || ACTIVE_CONTENT.test(mime);
    const name = encodeURIComponent(node.original_name ?? 'file');
    const headers = {
      'content-type': risky ? 'application/octet-stream' : active ? 'text/plain; charset=utf-8' : mime,
      'content-disposition': `${active ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`,
      'x-content-type-options': 'nosniff',
      // Sandbox everything except formats the browser renders natively (its PDF viewer needs plugins).
      ...(/^(application\/pdf|image\/(png|jpe?g|gif|webp|avif)|audio\/|video\/)/i.test(mime) ? {} : { 'content-security-policy': 'sandbox' }),
      'cache-control': 'private, max-age=31536000, immutable',
      'accept-ranges': 'bytes',
    };
    // Single byte ranges, so audio/video can seek (speaker snippets play as #t=start,end).
    const range = byteRange(c.req.header('range'), bytes.length);
    if (range === 'unsatisfiable') return c.body(null, 416, { 'content-range': `bytes */${bytes.length}` });
    if (range) return c.body(new Uint8Array(bytes.subarray(range.start, range.end + 1)), 206, { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${bytes.length}` });
    return c.body(new Uint8Array(bytes), 200, headers);
  });

  app.get('/api/nodes/:id/thumb', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const img = await thumbnail(ctx, actor, id);
    if (!img) throw new HttpError(404, 'no preview');
    return c.body(new Uint8Array(img), 200, { 'content-type': 'image/webp', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
  });

  /**
   * The user's verdict on an e-mail (spam / bulk / normal), optionally as a rule for the sender —
   * an explicit action, so it may become a rule (invariant 14). Leaving "spam" re-runs the full
   * pipeline (tasks, links, attachments).
   */
  app.post('/api/nodes/:id/mail-class', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ mailClass: z.enum(MAIL_CLASSES), rememberSender: z.boolean().optional() }), await c.req.json());
    const r = await setMailClass(ctx, actor, id, input.mailClass, input.rememberSender ?? false);
    if (!r) throw new HttpError(404, 'e-mail not found');
    return c.json(r);
  });
  app.delete('/api/senders/:id/mail-rule', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('node').set({ props: sql`props - 'mailClass'` }).where('id', '=', id).where('type', '=', 'person').execute());
    return c.json({ ok: true });
  });

  /** Explicit user decision on a file's security status: release a false positive or quarantine by hand. */
  app.post('/api/nodes/:id/security', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ action: z.enum(['release', 'quarantine']) }), await c.req.json());
    await ownFileOrAdmin(c, id);
    const ok = await withTenant(ctx.db, actor, async (tx) => {
      const node = await tx.selectFrom('node').select(['security', 'blob_sha256', 'props']).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
      if (!node?.blob_sha256) return false;
      // Releasing a blocked file is an admin decision (a scanner hit: super admin), see quarantine.ts.
      if (input.action === 'release' && node.security === 'quarantined' && !canRelease(quarantineScope(c), (node.props as { security?: { av?: { status?: string } } }).security?.av)) {
        throw new HttpError(403, 'only an admin can release a blocked file');
      }
      await tx
        .updateTable('node')
        .set({
          security: input.action === 'release' ? 'released' : 'quarantined',
          status: input.action === 'quarantine' ? 'quarantined' : 'ingesting',
          props: sql`props || jsonb_build_object('securityDecision', jsonb_build_object('action', ${input.action}::text, 'from', ${node.security}::text, 'at', now()))`,
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
      await tx
        .insertInto('feedback')
        .values({ id: newId(), tenant_id: actor.tenantId, user_id: actor.userId || null, target_type: 'node', target_id: id, verdict: input.action === 'release' ? 'released' : 'quarantined', note: `security was ${node.security}` })
        .execute();
      if (input.action === 'quarantine') await leaveCases(tx, actor, id);
      // Released: run the pipeline now (the stored scan is reused, the gate respects the release).
      if (input.action === 'release') await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: id });
      return true;
    });
    if (!ok) throw new HttpError(404, 'no file');
    return c.json({ ok: true });
  });

  app.get('/api/nodes/:id/neighbors', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const depth = parse(z.coerce.number().int().min(1).max(3).default(1), c.req.query('depth'));
    return c.json(await neighbors(ctx, actor, id, depth));
  });

  app.post('/api/nodes/:id/tags', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ name: z.string().min(1).max(60) }), await c.req.json());
    const r = await tagNode(ctx, actor, id, input.name);
    if (!r) throw new HttpError(404, 'node not found');
    return c.json(r, 201);
  });
  app.post('/api/edges', async (c) => {
    const input = parse(z.object({ src: uuid, dst: uuid, kind: z.enum(EDGE_KINDS) }), await c.req.json());
    const { id, created } = await addEdge(ctx, actor, input.src, input.dst, input.kind);
    // A link the user draws can join two matters into one case.
    if ((CASE_EDGES as readonly string[]).includes(input.kind)) await withTenant(ctx.db, actor, (tx) => assignCases(tx, actor, input.src));
    return c.json({ id, created }, 201);
  });
  // "Rückgängig" right after a drop: only the user's own confirmed link goes (never machine edges
  // or rejections). SPEC-GAP: a case formed by the link (assignCases) is not taken apart again.
  app.delete('/api/edges/:id', async (c) => {
    const gone = await removeUserEdge(ctx, actor, parse(uuid, c.req.param('id')));
    if (!gone) throw new HttpError(404, 'edge not found');
    if (gone.kind === 'in_case') await refreshCaseById(ctx, actor, gone.dst);
    return c.json({ ok: true });
  });

  // ---- Zia's memory --------------------------------------------------------------------------
  const memoryKind = z.enum(['preference', 'fact', 'routine', 'person', 'note']);
  app.get('/api/memory', async (c) => {
    const q = parse(z.object({ q: z.string().max(300).optional(), review: z.enum(['unreviewed', 'confirmed']).optional(), forgotten: z.enum(['1', 'true']).optional() }), c.req.query());
    if (q.q) return c.json(await recall(ctx, actor, q.q, { limit: 30, budget: 20_000 }));
    return c.json(await listMemories(ctx, actor, { ...(q.review ? { review: q.review } : {}), ...(q.forgotten ? { includeForgotten: true } : {}) }));
  });
  app.post('/api/memory', async (c) => {
    const input = parse(z.object({ text: z.string().min(3).max(500), kind: memoryKind.optional(), subjectId: uuid.optional(), personal: z.boolean().optional() }), await c.req.json());
    const r = await remember(ctx, actor, {
      text: input.text,
      kind: input.kind ?? guessMemoryKind(input.text),
      origin: 'user',
      ...(input.subjectId ? { subjectId: input.subjectId } : {}),
      ...(input.personal ? { personal: true } : {}),
    });
    return c.json(r, r.status === 'created' ? 201 : 200);
  });
  app.patch('/api/memory/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ text: z.string().min(3).max(500).optional(), kind: memoryKind.optional(), pinned: z.boolean().optional(), review: z.enum(['confirmed', 'rejected']).optional() }), await c.req.json());
    if (input.review && !(await setReview(ctx, actor, id, input.review))) throw new HttpError(404, 'memory not found');
    const { review: _r, ...patch } = input;
    if (Object.keys(patch).length) {
      const m = await updateMemory(ctx, actor, id, patch);
      if (!m) throw new HttpError(404, 'memory not found');
      return c.json(m);
    }
    return c.json({ ok: true });
  });
  /** Forget: kept as rejected, so Zia never learns it again (invariant 4). */
  app.delete('/api/memory/:id', async (c) => {
    if (!(await setReview(ctx, actor, parse(uuid, c.req.param('id')), 'rejected'))) throw new HttpError(404, 'memory not found');
    return c.json({ ok: true });
  });

  // ---- Cases (Vorgänge) --------------------------------------------------------------------
  const caseStatus = z.enum(['open', 'waiting', 'closed']);
  app.get('/api/cases', async (c) => {
    const q = parse(z.object({ status: caseStatus.optional(), domain: z.string().max(60).optional() }), c.req.query());
    const domainId = await domainOf(q.domain);
    return c.json(await listCases(ctx, actor, { ...(q.status ? { status: q.status } : {}), ...(domainId ? { domainId } : {}) }));
  });
  app.post('/api/cases', async (c) => {
    const input = parse(z.object({ title: z.string().min(1).max(200), nodeIds: z.array(uuid).max(200).default([]) }), await c.req.json());
    return c.json({ id: await createCase(ctx, actor, input.title, input.nodeIds) }, 201);
  });
  app.post('/api/cases/rebuild', async (c) => {
    admin(c);
    return c.json({ cases: await rebuildCases(ctx, actor) });
  });
  // Suggestions (nothing is written until the user accepts).
  app.get('/api/cases/suggest', async (c) => {
    const q = parse(z.object({ title: z.string().min(2).max(200) }), c.req.query());
    return c.json(await suggestForTitle(ctx, actor, q.title));
  });
  app.get('/api/cases/candidates', async (c) => c.json(await caseCandidates(ctx, actor)));
  app.post('/api/cases/candidates/:key/dismiss', async (c) => {
    await dismissCandidate(ctx, actor, parse(z.string().regex(/^[0-9a-f]{16}$/), c.req.param('key')));
    return c.json({ ok: true });
  });
  app.get('/api/cases/:id/suggestions', async (c) => c.json(await suggestForCase(ctx, actor, parse(uuid, c.req.param('id')))));
  app.get('/api/cases/:id', async (c) => {
    const r = await getCase(ctx, actor, parse(uuid, c.req.param('id')), loc(c));
    if (!r) throw new HttpError(404, 'case not found');
    return c.json(r);
  });
  app.patch('/api/cases/:id', async (c) => {
    const input = parse(z.object({ title: z.string().min(1).max(200).nullable().optional(), status: caseStatus.nullable().optional() }), await c.req.json());
    const ok = await updateCase(ctx, actor, parse(uuid, c.req.param('id')), {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
    if (!ok) throw new HttpError(404, 'case not found');
    return c.json({ ok: true });
  });
  app.put('/api/cases/:id/members/:nodeId', async (c) => {
    const r = await setCaseMember(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('nodeId')), true);
    if (!r) throw new HttpError(404, 'not found');
    return c.json({ ok: true, ...r });
  });
  app.delete('/api/cases/:id/members/:nodeId', async (c) => {
    if (!(await setCaseMember(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('nodeId')), false))) throw new HttpError(404, 'not found');
    return c.json({ ok: true });
  });

  // ---- Supertags (entity types, design doc §16i) -------------------------------------------
  const fieldDef = z.object({
    key: z.string().regex(KEY_RE),
    label: z.string().min(1).max(80),
    type: z.enum(FIELD_TYPES),
    options: z.array(z.string().min(1).max(80)).max(50).optional(),
    required: z.boolean().optional(),
  });
  const definition = z.object({
    name: z.string().min(1).max(80),
    key: z.string().regex(KEY_RE).optional(),
    icon: z.string().max(16).nullable().optional(),
    color: z.string().max(20).nullable().optional(),
    parentId: uuid.nullable().optional(),
    fields: z.array(fieldDef).max(60).optional(),
    hidden: z.boolean().optional(),
  });
  app.get('/api/supertags', async (c) => c.json(await listSupertags(ctx, actor, loc(c), { includeHidden: c.req.query('hidden') === '1' })));
  app.post('/api/supertags', async (c) => {
    const { hidden: _h, ...input } = parse(definition, await c.req.json());
    return c.json({ id: await createSupertag(ctx, actor, input) }, 201);
  });
  app.get('/api/supertags/:id', async (c) => {
    const d = await getSupertag(ctx, actor, c.req.param('id'), loc(c));
    if (!d) throw new HttpError(404, 'supertag not found');
    return c.json(d);
  });
  app.patch('/api/supertags/:id', async (c) => {
    const { key: _k, ...patch } = parse(definition.partial(), await c.req.json());
    await updateSupertag(ctx, actor, parse(uuid, c.req.param('id')), patch);
    return c.json({ ok: true });
  });
  app.delete('/api/supertags/:id', async (c) => {
    admin(c);
    await deleteSupertag(ctx, actor, parse(uuid, c.req.param('id')));
    return c.json({ ok: true });
  });
  app.get('/api/supertags/:id/instances', async (c) => {
    const q = parse(
      z.object({
        sort: z.string().max(40).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
        q: z.string().max(200).optional(),
        filter: z.string().max(4000).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        offset: z.coerce.number().int().min(0).optional(),
      }),
      c.req.query(),
    );
    const filters = q.filter
      ? parse(z.array(z.object({ key: z.string().regex(KEY_RE), op: z.enum(['eq', 'contains', 'gt', 'lt', 'empty', 'set']), value: z.unknown().optional() })).max(10), (() => {
          try {
            return JSON.parse(q.filter!);
          } catch {
            throw new HttpError(400, 'filter: invalid JSON');
          }
        })())
      : [];
    const r = await supertagInstances(ctx, actor, c.req.param('id'), { ...q, filters }, loc(c));
    if (!r) throw new HttpError(404, 'supertag not found');
    return c.json(r);
  });
  app.get('/api/nodes/:id/supertags', async (c) => {
    const r = await nodeSupertags(ctx, actor, parse(uuid, c.req.param('id')), loc(c));
    if (!r) throw new HttpError(404, 'node not found');
    return c.json(r);
  });
  app.put('/api/nodes/:id/supertags/:supertagId', async (c) =>
    c.json({ status: await applySupertag(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('supertagId')), { origin: 'user' }) }),
  );
  app.delete('/api/nodes/:id/supertags/:supertagId', async (c) => {
    await removeSupertag(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('supertagId')));
    return c.json({ ok: true });
  });
  app.put('/api/nodes/:id/fields/:key', async (c) => {
    const input = parse(z.object({ value: z.unknown() }), await c.req.json());
    return c.json({ status: await setField(ctx, actor, parse(uuid, c.req.param('id')), parse(z.string().regex(KEY_RE), c.req.param('key')), input.value, { origin: 'user' }) });
  });
  app.delete('/api/nodes/:id/fields/:key', async (c) => {
    await clearField(ctx, actor, parse(uuid, c.req.param('id')), parse(z.string().regex(KEY_RE), c.req.param('key')));
    return c.json({ ok: true });
  });

  // ---- Review (automatic first, correct later) -------------------------------------------
  app.get('/api/review', async (c) => {
    const limit = parse(z.coerce.number().int().min(1).max(200).default(50), c.req.query('limit'));
    return c.json(await reviewQueue(ctx, actor, limit));
  });

  app.post('/api/review/edges/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ verdict: z.enum(['confirmed', 'rejected']), note: z.string().max(1000).optional() }), await c.req.json());
    if (!(await reviewEdge(ctx, actor, id, input.verdict, input.note))) throw new HttpError(404, 'edge not found');
    return c.json({ ok: true });
  });

  app.post('/api/review/fields/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(
      z.object({
        verdict: z.enum(['confirmed', 'rejected', 'corrected']),
        value: z.object({ text: z.string().optional(), num: z.number().optional(), date: z.string().optional() }).optional(),
      }),
      await c.req.json(),
    );
    try {
      if (!(await reviewField(ctx, actor, id, input.verdict, input.value))) throw new HttpError(404, 'field not found');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, (err as Error).message);
    }
    return c.json({ ok: true });
  });

  // ---- Search ----------------------------------------------------------------------------
  app.get('/api/search', async (c) => {
    const q = parse(
      z.object({
        q: z.string().max(500).default(''),
        type: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        domain: z.string().max(60).optional(),
        mailClass: z.enum(MAIL_CLASSES).optional(),
        includeSpam: z.enum(['1', 'true']).optional(),
        supertag: z.string().max(60).optional(),
        literal: z.string().max(300).optional(),
      }),
      c.req.query(),
    );
    const domainId = await domainOf(q.domain);
    return c.json(
      await search(ctx, actor, {
        q: q.q,
        locale: loc(c),
        ...(q.literal ? { literal: q.literal.split(',').filter(Boolean) } : {}),
        ...(q.mailClass ? { mailClass: q.mailClass } : {}),
        ...(q.includeSpam ? { includeSpam: true } : {}),
        ...(q.supertag ? { supertag: q.supertag } : {}),
        ...(domainId ? { domainId } : {}),
        ...(q.type ? { types: q.type.split(',') } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      }),
    );
  });

  app.get('/api/suggest', async (c) => c.json(await suggest(ctx, actor, c.req.query('q') ?? '')));

  app.get('/api/topics', async (c) => {
    const l = loc(c);
    return c.json((await listTopics(ctx, actor)).map((t) => ({ ...t, title: builtinTitle(t.key, t.title, l) ?? t.title })));
  });

  // ---- Tags: pages, descriptions, folders (design §16k) ----------------------------------------
  app.get('/api/tags', async (c) => {
    const q = parse(z.object({ q: z.string().max(100).default(''), limit: z.coerce.number().int().min(1).max(500).default(20) }), c.req.query());
    return c.json(await listTags(ctx, actor, q.q, loc(c), q.limit));
  });
  app.get('/api/tags/:id', async (c) => {
    const t = await tagPage(ctx, actor, parse(uuid, c.req.param('id')), loc(c));
    if (!t) throw new HttpError(404, 'tag not found');
    return c.json(t);
  });
  app.patch('/api/tags/:id', async (c) => {
    const input = parse(
      z.object({
        title: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(2000).optional(),
        parentId: uuid.nullable().optional(),
        color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().optional(),
      }),
      await c.req.json(),
    );
    const id = parse(uuid, c.req.param('id'));
    if (input.parentId === id) throw new HttpError(400, 'parent cycle');
    let r: Awaited<ReturnType<typeof updateTag>>;
    try {
      r = await updateTag(ctx, actor, id, input);
    } catch (err) {
      if (err instanceof TagError) throw new HttpError(400, err.message);
      throw err;
    }
    if (!r) throw new HttpError(404, 'tag not found');
    return c.json({ ok: true, ...r });
  });
  app.post('/api/tags/:id/members', async (c) => {
    const input = parse(z.object({ add: z.array(uuid).max(500).optional(), remove: z.array(uuid).max(500).optional() }), await c.req.json());
    const r = await changeMembers(ctx, actor, parse(uuid, c.req.param('id')), input);
    if (!r) throw new HttpError(404, 'tag not found');
    return c.json(r);
  });
  app.post('/api/tags/:id/scan', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const t = await tagPage(ctx, actor, id, loc(c));
    if (!t) throw new HttpError(404, 'tag not found');
    if (!t.description.trim()) throw new HttpError(400, 'no description');
    if (t.lastScan?.current) return c.json({ queued: false, current: true });
    await ctx.queue.enqueueTagScan({ tenantId: actor.tenantId, userId: actor.userId, spaceId: actor.spaceId, tagId: id });
    return c.json({ queued: true }, 202);
  });
  /** One level of the virtual folders: `path` = segments joined by "/" (tag names or ids, years, typ:key). */
  app.get('/api/folder', async (c) => {
    const q = parse(
      z.object({
        path: z.string().max(1000).default(''),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        offset: z.coerce.number().int().min(0).max(100000).optional(),
        sort: z.enum(['asc', 'desc']).optional(),
        tag: uuid.optional(),
      }),
      c.req.query(),
    );
    const facets = parseFolderPath(q.path.split('/').map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    }).slice(0, 12));
    return c.json(
      await folderView(ctx, actor, facets, { locale: loc(c), ...(q.limit ? { limit: q.limit } : {}), ...(q.offset ? { offset: q.offset } : {}), ...(q.sort ? { sort: q.sort } : {}), ...(q.tag ? { tagId: q.tag } : {}) }),
    );
  });

  // ---- Meetings ----------------------------------------------------------------------------
  app.post('/api/meetings', async (c) => {
    const input = parse(z.object({ title: z.string().min(1).max(300).optional(), eventId: uuid.optional() }), await c.req.json().catch(() => ({})));
    const title = input.title ?? messages(loc(c)).meetingOn(fmtDay(new Date().toISOString(), loc(c)));
    const r = await createMeeting(ctx, actor, { title, ...(input.eventId ? { eventId: input.eventId } : {}) });
    if (!r) throw new HttpError(404, 'event not found');
    return c.json(r, 201);
  });
  app.post('/api/meetings/:noteId/recording', async (c) => {
    const noteId = parse(uuid, c.req.param('noteId'));
    const body = await c.req.parseBody();
    const file = body.file;
    if (!file || typeof file === 'string') throw new HttpError(400, 'no audio in field "file"');
    if (file.size > ctx.config.MAX_UPLOAD_MB * 1024 * 1024) throw new HttpError(413, `recording exceeds ${ctx.config.MAX_UPLOAD_MB} MB`);
    const startedAt = parse(z.iso.datetime({ offset: true }), typeof body.started_at === 'string' ? body.started_at : undefined);
    const r = await addRecording(ctx, actor, noteId, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name || 'recording.webm', ...(file.type ? { mime: file.type } : {}), startedAt });
    if (!r) throw new HttpError(404, 'meeting note not found');
    return c.json(r, 201);
  });
  const point = z.tuple([z.number(), z.number(), z.number().min(0).max(1), z.number().min(0)]); // x, y, pressure, ms since stroke start
  const markSchema = z.discriminatedUnion('kind', [
    z.object({
      id: uuid.optional(),
      kind: z.literal('stroke'),
      t: z.number().min(0).max(86_400),
      page: z.number().int().min(1).max(1000).optional(),
      payload: z.object({ points: z.array(point).min(1).max(5000), color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/), width: z.number().min(0.1).max(100), tool: z.enum(['pen', 'highlighter']).optional() }),
    }),
    z.object({
      id: uuid.optional(),
      kind: z.literal('text'),
      t: z.number().min(0).max(86_400),
      page: z.number().int().min(1).max(1000).optional(),
      payload: z.object({ text: z.string().min(1).max(20_000) }),
    }),
  ]);
  app.post('/api/meetings/:noteId/marks', async (c) => {
    const noteId = parse(uuid, c.req.param('noteId'));
    const input = parse(z.object({ marks: z.array(markSchema).max(500) }), await c.req.json());
    const r = await addMarks(ctx, actor, noteId, input.marks);
    if (!r) throw new HttpError(404, 'meeting note not found');
    return c.json(r, 201);
  });
  app.delete('/api/meetings/:noteId/marks', async (c) => {
    const input = parse(z.object({ ids: z.array(uuid).min(1).max(500) }), await c.req.json());
    return c.json({ deleted: await deleteMarks(ctx, actor, parse(uuid, c.req.param('noteId')), input.ids) });
  });
  // ---- Handwriting blocks on a page (strokes per node and block) -----------------------------
  const inkPayload = z.object({ points: z.array(point).min(1).max(5000), color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/), width: z.number().min(0.1).max(100) });
  app.get('/api/nodes/:id/ink/:block', async (c) => {
    const r = await listInk(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('block')));
    if (!r) throw new HttpError(404, 'node not found');
    return c.json(r);
  });
  app.post('/api/nodes/:id/ink/:block', async (c) => {
    const input = parse(z.object({ strokes: z.array(z.object({ id: uuid.optional(), payload: inkPayload })).min(1).max(200) }), await c.req.json());
    const ids = await addInk(ctx, actor, parse(uuid, c.req.param('id')), parse(uuid, c.req.param('block')), input.strokes);
    if (!ids) throw new HttpError(404, 'node not found');
    return c.json({ ids }, 201);
  });
  app.delete('/api/nodes/:id/ink', async (c) => {
    const input = parse(z.object({ ids: z.array(uuid).min(1).max(500) }), await c.req.json());
    return c.json({ deleted: await deleteInk(ctx, actor, parse(uuid, c.req.param('id')), input.ids) });
  });

  app.get('/api/meetings/:noteId', async (c) => {
    const m = await getMeeting(ctx, actor, parse(uuid, c.req.param('noteId')));
    if (!m) throw new HttpError(404, 'meeting note not found');
    return c.json(m);
  });
  app.get('/api/speaker-questions', async (c) => c.json(await listQuestions(ctx, actor)));
  app.post('/api/speaker-questions/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const answer = parse(
      z.union([z.object({ personId: uuid }), z.object({ newPerson: z.object({ name: z.string().trim().min(1).max(200) }) }), z.object({ skip: z.literal(true) })]),
      await c.req.json(),
    );
    const r = await answerQuestion(ctx, actor, id, answer);
    if (r === 'not_found') throw new HttpError(404, 'no open question');
    if (r === 'bad_person') throw new HttpError(400, 'unknown person');
    return c.json(r);
  });
  app.patch('/api/utterances/:id', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(z.object({ personId: uuid.nullable() }), await c.req.json());
    const r = await correctUtterance(ctx, actor, id, input.personId);
    if (r === 'not_found') throw new HttpError(404, 'utterance not found');
    if (r === 'bad_person') throw new HttpError(400, 'unknown person');
    return c.json({ ok: true });
  });
  /** Accept (optionally edited) or reject an action item the recording suggested. */
  app.post('/api/action-items/:id/review', async (c) => {
    const id = parse(uuid, c.req.param('id'));
    const input = parse(
      z.union([
        z.object({ accept: z.literal(true), title: z.string().trim().min(1).max(300).optional(), due: z.iso.date().nullable().optional(), assigneeId: uuid.nullable().optional() }),
        z.object({ accept: z.literal(false) }),
      ]),
      await c.req.json(),
    );
    const r = await reviewActionItem(ctx, actor, id, input);
    if (r === 'not_found') throw new HttpError(404, 'no open action item');
    if (r === 'bad_person') throw new HttpError(400, 'unknown person');
    return c.json(r);
  });
  app.get('/api/people/:id/statements', async (c) => {
    const limit = parse(z.coerce.number().int().min(1).max(1000).default(200), c.req.query('limit'));
    return c.json(await personStatements(ctx, actor, parse(uuid, c.req.param('id')), limit));
  });
  app.delete('/api/people/:id/voiceprint', async (c) => c.json({ deleted: await deleteVoiceprint(ctx, actor, parse(uuid, c.req.param('id'))) }));
  app.get('/api/settings/meetings', async (c) => c.json(await meetingSettings(ctx, actor)));
  app.put('/api/settings/meetings', async (c) => {
    admin(c);
    const input = parse(z.object({ speakerRecognition: z.boolean() }), await c.req.json());
    await setSpeakerRecognition(ctx, actor, input.speakerRecognition);
    return c.json(await meetingSettings(ctx, actor));
  });

  // ---- Debug -----------------------------------------------------------------------------
  // Debug views list the whole tenant's jobs and model runs: owners only.
  app.get('/api/debug/jobs', async (c) => {
    admin(c);
    return c.json(await recentJobs(ctx, actor));
  });

  app.get('/api/debug/model-runs', async (c) => {
    admin(c);
    return c.json(await withTenant(ctx.db, actor, (tx) => tx.selectFrom('model_run').selectAll().orderBy('created_at', 'desc').limit(100).execute()));
  });

  return app;
}
