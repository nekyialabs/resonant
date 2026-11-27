import { useMemo, useState } from "react";
import { Search, Sparkles } from "lucide-react";
import { apiFor, type SkillInfo, type SkillState } from "../api";
import { Empty } from "../components/ui/Empty";
import { Select } from "../components/ui/Select";
import { toast } from "../components/ui/toast";
import { useSettings } from "./sections";
import { ExtBar, ExtGroup, ExtSkeleton } from "./ext";
import { folderLabel, useExtensions } from "./useExtensions";
import { useAgentName, withAgent } from "../agent";

// Settings › Skills: every skill and custom command Claude Code has on that machine, where
// each comes from, and how much Claude sees of it (Claude Code's skillOverrides, saved in
// its own settings.json, so the terminal follows the same choice).

const STATES: { value: SkillState; label: string; sub: string }[] = [
  { value: "on", label: "On", sub: "Claude uses it when it fits" },
  { value: "name-only", label: "Name only", sub: "listed without its description" },
  { value: "user-invocable-only", label: "Only when typed", sub: "hidden from Claude; /name still works" },
  { value: "off", label: "Off", sub: "gone for Claude and for you" },
];

export function SkillsSection() {
  const agent = useAgentName();
  const { machine } = useSettings();
  const ext = useExtensions(machine);
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState("");
  const info = ext.info;

  const set = async (s: SkillInfo, state: SkillState) => {
    setSaving(s.name);
    const before = s.state;
    // Show it at once; the list comes back from Claude Code after.
    ext.setInfo((i) => i && { ...i, skills: i.skills.map((x) => (x.name === s.name ? { ...x, state } : x)) });
    try {
      await apiFor(machine).setSkill(s.name, state);
      toast({
        kind: "done",
        text: `/${s.name}: ${STATES.find((x) => x.value === state)?.label.toLowerCase()}.`,
        action: { label: "Undo", run: () => void set({ ...s, state }, before) },
      });
    } catch (err) {
      ext.setInfo((i) => i && { ...i, skills: i.skills.map((x) => (x.name === s.name ? { ...x, state: before } : x)) });
      toast({ kind: "error", text: (err as Error).message });
    } finally {
      setSaving("");
    }
  };

  const skills = info?.skills ?? [];
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? skills.filter((s) => `${s.name} ${s.description} ${s.plugin ?? ""}`.toLowerCase().includes(t)) : skills;
  }, [skills, q]);

  const groups: { key: string; title: string; hint?: string; list: SkillInfo[] }[] = [
    { key: "user", title: "Yours", hint: undefined, list: shown.filter((s) => s.source === "user") },
    { key: "project", title: `This folder · ${folderLabel(ext.folder, info?.home ?? "")}`, list: shown.filter((s) => s.source === "project") },
    ...pluginGroups(shown.filter((s) => s.source === "plugin")),
    { key: "builtin", title: "Built into Claude Code", list: shown.filter((s) => s.source === "builtin" || s.source === "other") },
  ].filter((g) => g.list.length);

  return (
    <>
      <p className="st-lead">
        Skills teach {agent} how to do a particular job. {agent} reads each one's description to decide when to use it, and you can run any of them with <code>/name</code>. Your
        choices here also apply in the terminal.
      </p>
      <p className="st-note ext-legend">
        {STATES.map((x, i) => (
          <span key={x.value}>
            <b>{x.label}</b>: {withAgent(x.sub, agent)}
            {i < STATES.length - 1 ? ". " : "."}
          </span>
        ))}
      </p>
      <ExtBar machine={machine} info={info} folder={ext.folder} onFolder={ext.setFolder} loading={ext.loading} onRefresh={() => void ext.reload()} />
      {ext.error && <p className="error small">{ext.error}</p>}
      {skills.length > 8 && (
        <label className="ext-search">
          <Search size={14} strokeWidth={1.75} aria-hidden="true" />
          <input className="field" type="search" placeholder={`Search ${skills.length} skills`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search skills" />
        </label>
      )}
      {!info && ext.loading && <ExtSkeleton label="Asking Claude Code for its skills" />}
      {info && !shown.length && (
        <Empty Icon={Sparkles} title={q ? "No skill matches" : "No skills yet"} compact>
          {q ? "Try another word." : "Skills live in ~/.claude/skills, in a project's .claude/skills, or come with plugins."}
        </Empty>
      )}
      {groups.map((g) => (
        <ExtGroup key={g.key} title={g.title} hint={g.hint}>
          {g.list.map((s) => (
            <div key={s.name} className={`ext-row ${s.state === "off" ? "is-off" : ""}`}>
              <div className="ext-main">
                <div className="ext-title">
                  <span className="ext-name mono">/{s.name}</span>
                  {s.command && <span className="machine-tag">command</span>}
                </div>
                {s.description && <div className="ext-desc">{s.description}</div>}
              </div>
              <div className="ext-ctl">
                <Select
                  className="ext-state-pick"
                  variant="bare"
                  label={`How ${agent} sees /${s.name}`}
                  value={s.state}
                  disabled={saving === s.name}
                  onChange={(v) => void set(s, v as SkillState)}
                  options={STATES.map((x) => ({ value: x.value, label: x.label, dot: x.value === "off" ? "off" : x.value === "on" ? "on" : undefined }))}
                />
              </div>
            </div>
          ))}
        </ExtGroup>
      ))}
      {info && info.agents.length > 0 && !q && (
        <details className="ext-details">
          <summary>Subagents · {info.agents.length}</summary>
          <p className="st-note">Helpers {agent} can hand a task to. They come from Claude Code, your ~/.claude/agents folder, projects and plugins.</p>
          <div className="st-card">
            {info.agents.map((a) => (
              <div key={a.name} className="ext-row">
                <div className="ext-main">
                  <span className="ext-name">{a.name}</span>
                  {a.description && <div className="ext-desc">{a.description}</div>}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

function pluginGroups(list: SkillInfo[]) {
  const by = new Map<string, SkillInfo[]>();
  for (const s of list) {
    const k = s.plugin ?? "plugin";
    by.set(k, [...(by.get(k) ?? []), s]);
  }
  return [...by].map(([plugin, items]) => ({ key: `plugin:${plugin}`, title: `From ${plugin}`, hint: undefined as string | undefined, list: items }));
}
