import type { AnalysisContext, DocumentAnalysis } from '../../core/document/analysis-context';
import { denoProjectIssue, denoTool } from '../../core/document/analysis-context';
import type { LanguageIssue } from '../../protocol/language';
import type { ProviderSupport } from './document-support';

export type SupportAction = { kind: 'environment' | 'provider' | 'details' | 'restart' | 'automatic' | 'install' | 'locate' | 'help' | 'log' | 'problems' | 'run';
  label: string; server?: string; runtime?: string;
  /** `run`: the command line that starts in a new terminal of the window, where the person watches it. */
  command?: { line: string; cwd: string } };
/** `label` is the short status beside the language name; `title` is the one sentence
 * that says what is wrong, and `action` the one control that addresses its cause. */
export type SupportPresentation = { label: string; tone: 'neutral' | 'warning' | 'busy'; title?: string; description?: string;
  action?: SupportAction; secondary?: SupportAction; working?: boolean };

/** A path as a person recognizes it: the program and the two folders that hold it. */
export function shortPath(file: string): string {
  const parts = file.replaceAll('\\', '/').split('/').filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : file;
}

/** What a failed call says, without the wrappers each layer put around it. */
export function plainReason(message: string | undefined): string | undefined {
  const line = message?.split('\n').find(text => text.trim())?.replace(/^(?:\s*(?:\w*Error|Error invoking remote method '[^']*'):\s*)+/, '').trim();
  return line ? line.slice(0, 300) : undefined;
}
/** The one control that opens the choice of what the analysis is based on. */
export function environmentAction(kind: AnalysisContext['kind']): SupportAction {
  return { kind: 'environment', label: kind === 'compilation' ? 'Choose build configuration…' : kind === 'python' ? 'Choose Python environment…' : kind === 'typescript' ? 'Choose TypeScript…' : 'Choose environment…' };
}

/** One cause, one sentence, one action. `subject` is what the person lost, such as
 * "Java support"; tool names appear only when one of several tools is affected. */
export function presentIssue(issue: LanguageIssue | undefined, subject: string, server: string, unstarted = false): Required<Pick<SupportPresentation, 'title'>> & Pick<SupportPresentation, 'description' | 'action' | 'secondary'> {
  const log: SupportAction = { kind: 'log', label: 'Show log', server };
  const locate: SupportAction = { kind: 'locate', label: 'I already have it…', server };
  switch (issue?.kind) {
    // An address in a piece of advice ("install coursier (https://get-coursier.io/)") is not a download that failed.
    case 'download-failed': {
      const again: SupportAction = { kind: 'restart', label: 'Try again', server };
      // Where the failure's words name what stood in the way, the person reads that, not the words.
      if (issue.cause === 'offline') return { title: `Couldn't download ${subject}.`, description: 'This computer could not reach the download server. Setdown tries again when the connection is back.', action: again };
      if (issue.cause === 'storage') return { title: `Couldn't set up ${subject}.`, description: 'Setdown could not write to the folder it keeps language tools in. The disk may be full, or the folder may not be writable.', action: again };
      if (issue.cause === 'refused') return { title: `Couldn't download ${subject}.`,
        description: "GitHub refused the request. An access token in this computer's environment (GITHUB_TOKEN) may have expired, or too many requests were made. Try again later.", action: again };
      return { title: `Couldn't ${/download|network|fetch|connect|resolv|timed out|offline|dns|certificate|http|socket/i.test((issue.detail ?? '').replace(/https?:\/\/\S+/g, '')) ? 'download' : 'set up'} ${subject}.`,
        description: issue.detail, action: again };
    }
    // Outside the supported languages a tool waits to be asked for; the same button installs it.
    case 'downloads-off': return { title: `${subject} isn't installed.`,
      description: issue.optional ? 'Setdown asks before it downloads a tool for this language.' : 'Downloads are off.', action: { kind: 'install', label: `Install ${subject}`, server } };
    case 'no-installer': return { title: `${subject} isn't installed.`, description: [issue.detail ?? `Setdown can't install it by itself.`, issue.shell].filter(Boolean).join(' '),
      ...(issue.help ? { action: { kind: 'help', label: 'How to install ↗', server }, secondary: locate } : { action: locate }) };
    case 'executable': {
      const choose: SupportAction = { kind: 'locate', label: 'Choose program…', server };
      return { title: `${subject} can't start.`,
        description: `It is set to run ${shortPath(issue.path)}, which ${issue.missing ? 'no longer exists' : 'did not start as a language tool'}.`,
        ...(issue.automatic ? { action: { kind: 'automatic', label: 'Use automatic setup', server }, secondary: issue.missing ? choose : log } : { action: choose, ...(issue.missing ? {} : { secondary: log }) }) };
    }
    case 'runtime': return { title: `${subject} needs ${issue.runtime}${issue.required ? ` ${issue.required} or newer` : ''}.`,
      description: [issue.found ? `Found ${issue.runtime} ${issue.found}.` : issue.required ? `No suitable ${issue.runtime} was found.` : `${issue.runtime} was not found.`, issue.shell].filter(Boolean).join(' '),
      action: { kind: 'help', label: 'How to install ↗', server, runtime: issue.runtime }, secondary: log };
    // The tool's own sentence says why. Starting it again ends the same way; the button looks
    // for a newer version, which is the one thing that can change the answer.
    case 'outdated': return { title: `${subject} can't run in the version on this computer.`, description: issue.detail,
      action: { kind: 'restart', label: 'Look for a newer version', server }, secondary: log };
    // What can change the answer comes first: another start. The log is for whoever wants the tool's own words.
    case 'startup': return { title: issue.slow ? `${subject} is taking too long to start.` : `${subject} can't start.`,
      description: issue.slow ? issue.detail ?? 'It did not answer. A busy computer or a very large project can cause this.' : issue.detail,
      action: { kind: 'restart', label: 'Try again', server }, secondary: log };
    case 'crashed': return { title: `${subject} stopped unexpectedly.`, action: { kind: 'restart', label: 'Restart', server }, secondary: log };
    default: return unstarted ? { title: `${subject} can't start.`, action: { kind: 'restart', label: 'Try again', server } }
      : { title: `${subject} stopped unexpectedly.`, action: { kind: 'restart', label: 'Restart', server }, secondary: log };
  }
}

/** The one sentence beside the language name, and the one action that addresses its cause.
 *
 * Every sentence here is something that was observed: a tool that did not start or stopped, a
 * choice a person made that names something missing, a symptom the tool itself reported. What
 * Setdown merely infers from the project's files (no build configuration was found) is never a
 * status: it appears as the explanation beside a symptom, and nowhere while there is none.
 *
 * The facts come from `providers` alone, so the name in the location bar and the panel behind it
 * cannot disagree: both are given the same providers. `policy` adds only what a person chose for
 * the project (analysis turned off, which tool), which no provider can report about itself. */
export function presentSupport(providers: ProviderSupport[], policy?: DocumentAnalysis | AnalysisContext, language = 'Code'): SupportPresentation {
  const servers = providers.filter(p => p.kind === 'server');
  const active = servers.filter(p => p.state === 'ready');
  const chosen = policy && 'analysisSelection' in policy ? policy.analysisSelection : undefined;
  const projectOff = chosen?.mode === 'off';
  const offDescription = chosen?.source === 'project' ? 'Analysis is turned off for this project.' : 'Analysis is turned off by the app default.';
  // What stops is the language's support, unless another tool still serves the document.
  const subject = (provider: ProviderSupport) => active.some(p => p.id !== provider.id) ? provider.name : `${language} support`;
  const remaining = (provider: ProviderSupport) => { const names = active.filter(p => p.id !== provider.id).map(p => p.name); return names.length ? `${names.join(', ')} still works.` : undefined; };
  const failed = servers.find(p => p.state === 'failed' && !p.recovery?.retrying);
  const stopped = () => {
    const partial = remaining(failed!), shown = presentIssue(failed!.issue, subject(failed!), failed!.id, !failed!.recovery);
    // Without a known cause the tool's own words are the only explanation there is.
    const reason = shown.description ?? (failed!.issue ? undefined : plainReason(failed!.message));
    return { label: partial ? 'Limited' : failed!.issue?.kind === 'no-installer' || failed!.issue?.kind === 'downloads-off' ? 'Needs setup' : 'Not working', tone: 'warning' as const,
      ...shown, description: [reason, partial].filter(Boolean).join(' ') || undefined };
  };
  const contexts = servers.flatMap(p => p.analysis ? [p.analysis.context] : []);
  // A tool that cannot start at all comes first: no environment choice can start it. A tool
  // that stopped, or failed for an unknown reason, may have stopped because of its environment.
  if (failed?.issue && failed.issue.kind !== 'crashed' && failed.issue.kind !== 'startup') return stopped();
  const environment = contexts.find(context => context.environment === 'action-needed');
  if (environment) return { label: 'Needs setup', tone: 'warning', title: environment.issues[0]?.message ?? 'Choose an environment for this project.', action: environmentAction(environment.kind) };
  if (failed) return stopped();
  const limited = contexts.find(context => context.environment === 'partial');
  if (limited) return { label: 'Limited', tone: 'warning', title: limited.issues[0]?.message ?? 'The project environment has limitations.',
    // A project of another tool is not repaired in the environment: the person takes that tool,
    // in one step. The panel opens the list of tools instead where this one is not offered.
    action: limited.issues[0]?.code === denoProjectIssue ? { kind: 'provider', label: "Use Deno's tool", server: denoTool } : { kind: 'details', label: 'Review environment…' } };
  // The tool answered, and said itself that something this file brings in was not found. Only now
  // does what Setdown inferred about the project become worth saying, as the likely reason.
  const symptom = active.find(p => p.unresolved?.count);
  if (symptom) {
    const { count, noun } = symptom.unresolved!, context = symptom.analysis?.context;
    const problems: SupportAction = { kind: 'problems', label: 'Show problems' };
    // Where Setdown knows the command that mends it, that command is the action: choosing another
    // TypeScript does nothing for packages that were never installed.
    const fix = context?.hints?.find(hint => hint.command)?.command;
    return { label: 'Limited', tone: 'warning', title: `${count} ${noun}${count === 1 ? ' was' : 's were'} not found, so results here are incomplete.`,
      description: context?.hints?.[0]?.message,
      ...(fix ? { action: { kind: 'run' as const, label: `Run ${fix.line}`, command: fix }, secondary: problems } : context?.kind ? { action: environmentAction(context.kind), secondary: problems } : { action: problems }) };
  }
  const missing = servers.find(p => p.state === 'missing');
  if (missing && (missing.issue || missing.message)) {
    const partial = remaining(missing);
    const shown = missing.issue ? presentIssue(missing.issue, subject(missing), missing.id, true)
      : { title: `${subject(missing)} isn't available.`, description: missing.message, action: { kind: 'details' as const, label: 'Tool settings…', server: missing.id } };
    // A tool Setdown cannot install is a quiet state: the file still opens and edits as before.
    // The sentence and its action are there when the person opens the status.
    const quiet = missing.issue?.kind === 'no-installer';
    // A tool that waits to be asked for is not a fault: the name says so without a warning.
    const optional = missing.issue?.kind === 'downloads-off' && !!missing.issue.optional;
    // An offer to install a tool never hides a warning about the file itself.
    const warned = optional && providers.some(p => p.kind === 'builtin' && p.state === 'failed');
    if (!warned && (!quiet || !active.length)) return { label: quiet ? '' : optional ? 'Not installed' : partial ? 'Limited' : 'Needs setup', tone: quiet || optional ? 'neutral' : 'warning', ...shown,
      description: [shown.description, partial].filter(Boolean).join(' ') || undefined };
  }
  const localFailure = providers.find(p => p.kind === 'builtin' && p.state === 'failed');
  if (localFailure) return { label: 'Limited', tone: 'warning', title: localFailure.message ?? `${localFailure.name} checks are limited.`, action: { kind: 'details', label: 'Review checks…', server: localFailure.id } };
  const request = providers.find(p => p.messages?.some(message => message.actions.length));
  if (request) return { label: 'Needs answer', tone: 'warning', title: `${request.name} has a question.`, action: { kind: 'details', label: 'Answer…', server: request.id } };
  // A tool's warning or error is announced; what it merely mentions waits in the panel.
  const notice = providers.find(p => p.messages?.some(message => message.severity === 'error' || message.severity === 'warning'));
  if (notice) return { label: 'Notice', tone: 'warning', title: `${notice.name} has a message.`, action: { kind: 'details', label: 'Read…', server: notice.id } };
  const recovery = servers.find(p => p.recovery?.retrying);
  if (recovery) return { label: 'Reconnecting…', tone: 'busy', title: `Reconnecting ${subject(recovery)}…`, description: `Attempt ${recovery.recovery!.attempt} of 3.` };
  const starting = servers.find(p => p.state === 'starting');
  // Setdown says once that it is fetching a tool; an ordinary start stays quiet.
  if (starting?.preparing) return { label: 'Setting up…', tone: 'busy', title: `Setting up ${subject(starting)}…`, description: starting.message };
  if (starting) return { label: '', tone: 'busy', description: starting.slow ? 'Starting… Still waiting for the tool to answer. Large tools and busy computers can need a minute or two.' : 'Starting…' };
  if (active.some(p => p.analysis?.analysis === 'working' && p.analysis.progress.length)) return { label: '', tone: 'busy', working: true };
  if (active.length) return { label: '', tone: 'neutral', working: true };
  const change: SupportAction | undefined = projectOff && policy && 'servers' in policy && policy.servers.some(s => s.role === 'primary') ? { kind: 'provider', label: 'Change…' } : undefined;
  if (providers.some(p => p.state === 'ready' && p.checks !== 'none')) return { label: '', tone: 'neutral', description: projectOff ? `${offDescription} Local checks remain available.` : 'Only local checks are active.', action: change };
  if (!projectOff && policy && 'servers' in policy && !policy.servers.some(s => s.role === 'primary'))
    return { label: '', tone: 'neutral', description: 'Syntax highlighting and editing support are available. The default support for this language does not include project analysis.' };
  return { label: '', tone: 'neutral', description: projectOff ? offDescription : 'No project checks are active for this document.', action: change };
}

export function providerStatus(provider: ProviderSupport): string {
  if (provider.recovery?.retrying) return 'Reconnecting';
  return ({ ready: provider.kind === 'builtin' ? 'Built in' : 'Connected', starting: 'Starting', failed: 'Stopped', missing: 'Not installed', off: 'Off' })[provider.state];
}
export function analysisResult(provider: ProviderSupport): string {
  if (provider.state !== 'ready') return providerStatus(provider);
  const observation = provider.analysis;
  if (!observation) return provider.checks === 'syntax' ? 'Syntax only' : provider.checks !== 'none' ? provider.checks : 'Editing support';
  if (observation.progress.length && observation.analysis === 'working') return 'Analyzing…';
  if (observation.freshness === 'stale') return 'Waiting for results after the latest change';
  if (observation.analysis === 'observed') return observation.scope === 'project' ? 'Project results received' : 'Results received for this open file';
  return 'Waiting for analysis results';
}
/** Keep enough parent context to distinguish nested projects. Full paths remain
 * keyboard-accessible in details; this label never determines the actual scope. */
export function projectLabel(root: string): string {
  return root.replaceAll('\\', '/').split('/').filter(Boolean).slice(-2).join(' / ') || root;
}
export function selectionSource(context: AnalysisContext): string {
  return context.selectionSource === 'notebook' ? 'Notebook environment' : context.selectionSource === 'project' ? 'Project selection' : context.selectionSource === 'connection' ? 'Connection settings' : 'Automatic selection';
}

/** Empty Problems never implies that every open file or the project was checked. */
export function problemsEmpty(providers: ProviderSupport[]): string {
  const checked = providers.filter(p => p.state === 'ready' && p.checks !== 'none');
  if (providers.some(p => (p.state === 'ready' || p.state === 'starting') && p.analysis && (p.analysis.analysis !== 'observed' || p.analysis.freshness === 'stale')))
    return 'No diagnostics reported. Some analysis results are still pending.';
  if (!checked.length) return 'No diagnostics reported. Check code support to see which checks are active.';
  return 'No diagnostics reported by the active checks. This does not establish project-wide coverage.';
}
