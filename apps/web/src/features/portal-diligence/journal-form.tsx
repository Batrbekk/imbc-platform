import { Combobox } from "@base-ui/react/combobox";
import {
  smeDiligenceRunInputSchema,
  isValidBin,
  type SmeDiligenceRun,
  type SmeDiligenceRunInput,
  type SmeDiligenceRunDetail,
} from "@imbc/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useSmallScreen } from "@/portal/ui/use-small-screen";
import { Panel } from "@/portal/ui/panel";
import { Field, inputClass } from "@/portal/ui/field";
import { Button } from "@/portal/ui/button";
import { useSmeClient } from "@/features/sme-tasks/client";
import type { Me } from "@/lib/session";
import { type Client } from "./client";
import { useWrite } from "./write";
import { Feedback, ThreadLink } from "./card";
type Company = { profileId: string; bin: string; name: string };
export function JournalForm({
  client,
  me,
  request,
  prior,
  preset,
  close,
  saved,
}: {
  client: Client;
  me: Me;
  request?: string;
  prior?: SmeDiligenceRun;
  /** Компания, выбранная заранее (меню ⋯ каталога «Провести Due Diligence», прототип `sme.js` `sme-dd`). */
  preset?: Company;
  close: () => void;
  saved: (r: SmeDiligenceRunDetail) => void;
}) {
  const small = useSmallScreen(),
    t = useTranslations("smeJournal"),
    p = useTranslations("portalDiligence"),
    sme = useSmeClient(me);
  const [mode, selectMode] = useState<"profile" | "bin">(prior && !prior.profileId ? "bin" : "profile"),
    [bin, setBin] = useState(prior?.bin ?? ""),
    [name, setName] = useState(prior?.companyName ?? ""),
    [find, setFind] = useState(prior?.companyName ?? preset?.name ?? ""),
    [chosen, choose] = useState<Company | null>(
      prior?.profileId && prior.companyName
        ? { profileId: prior.profileId, bin: prior.bin, name: prior.companyName }
        : (preset ?? null),
    ),
    [basis, setBasis] = useState(""),
    [reply, setReply] = useState(""),
    [invalid, setInvalid] = useState(false),
    [claiming, setClaiming] = useState(false),
    [claimFailed, setClaimFailed] = useState(false);
  const taskQ = useQuery({
    queryKey: [...sme.key, "journal-task", request],
    queryFn: ({ signal }) => sme.detail("due_diligence", request!, signal),
    enabled: !!request && !small,
    retry: false,
    gcTime: 0,
  });
  const task = taskQ.isError ? undefined : taskQ.data?.task;
  const text = mode === "bin" ? bin : find,
    eligibleBin = /^\d{12}$/.test(bin) && isValidBin(bin);
  const q = useQuery({
    queryKey: ["sme-journal-companies", client.owner, client.instance, text],
    queryFn: ({ signal }) => client.journalCompanies(text, signal),
    enabled: !small && !request && (mode === "profile" || eligibleBin),
    gcTime: 0,
    retry: false,
  });
  const options = q.isError ? [] : (q.data?.items ?? []),
    match = mode === "bin" && eligibleBin ? options.find((x) => x.bin === bin) : null,
    unmatched = mode === "bin" && eligibleBin && q.isSuccess && !q.isError && !match;
  const isMine = !!task && task.status === "in_progress" && task.owner?.id === me.user.id;
  const selection = request
    ? task && isMine
      ? { mode: "profile" as const, profileId: task.profileId }
      : null
    : mode === "profile"
      ? chosen
        ? { mode: "profile" as const, profileId: chosen.profileId }
        : null
      : eligibleBin && (match || (unmatched && name.trim()))
        ? { mode: "bin" as const, bin, ...(!match ? { companyName: name.trim() } : {}) }
        : null;
  const data = smeDiligenceRunInputSchema.safeParse({
    selection,
    basis,
    ...(request ? { request: { id: request, reply } } : {}),
  });
  const write = useWrite((v: SmeDiligenceRunInput, k) => client.startJournal(v, k), saved);
  const claim = async () => {
    if (!task || claiming) return;
    setClaiming(true);
    setClaimFailed(false);
    try {
      await sme.change(task, "claim");
      await taskQ.refetch();
    } catch {
      setClaimFailed(true);
    } finally {
      setClaiming(false);
    }
  };
  if (small) return null;
  return (
    <Panel
      open
      title={t("newDD")}
      icon="shield-check"
      kind="sme-dd"
      onClose={close}
      dirty={!!basis || !!reply || !!bin || (!!chosen && chosen.profileId !== preset?.profileId)}
      footer={
        <>
          <Button label={t("cancel")} data-fa="close-panel" />
          <Button
            primary
            form="sme-dd-form"
            type="submit"
            label={t("runAdata")}
            disabled={write.saving || (!!request && !isMine)}
          />
        </>
      }
    >
      <form
        className="sme-form"
        id="sme-dd-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setInvalid(!data.success);
          if (data.success) void write.submit(data.data);
        }}
      >
        <fieldset disabled={write.saving || write.locked} className="contents">
          {!request ? (
            <div className="sme-radios">
              {(["profile", "bin"] as const).map((v) => (
                <label key={v}>
                  <input
                    name="mode"
                    type="radio"
                    value={v}
                    checked={v === mode}
                    onChange={() => {
                      selectMode(v);
                      setInvalid(false);
                    }}
                  />
                  {t(v === "profile" ? "pick" : "manual")}
                </label>
              ))}
            </div>
          ) : null}
          {request ? (
            task ? (
              <>
                <Field label={t("company")} id="sme-company">
                  <input id="sme-company" className={inputClass} value={task.company} disabled />
                </Field>
                <div className="sme-info">
                  {task.bin}
                  {task.threadId ? (
                    <div>
                      <ThreadLink threadId={task.threadId} />
                    </div>
                  ) : null}
                  {task.status === "free" ? (
                    <Button small label={t("claim")} disabled={claiming} onClick={() => void claim()} />
                  ) : !isMine ? (
                    <p>{t("held")}</p>
                  ) : null}
                  {claimFailed ? <p role="alert">{p("conflict")}</p> : null}
                </div>
              </>
            ) : (
              <Feedback retry={taskQ.isError ? () => void taskQ.refetch() : undefined} />
            )
          ) : mode === "profile" ? (
            <Field label={t("company")} id="sme-company">
              <div className="sme-combo">
                <Combobox.Root<Company>
                  items={options}
                  filter={null}
                  value={chosen}
                  inputValue={find}
                  itemToStringLabel={(x) => x.name}
                  isItemEqualToValue={(x, y) => x.profileId === y.profileId}
                  onInputValueChange={(v) => {
                    setFind(v);
                    if (chosen && v !== chosen.name) choose(null);
                  }}
                  onValueChange={(v) => {
                    choose(v);
                    setFind(v?.name ?? "");
                  }}
                >
                  <Combobox.Input id="sme-company" className={inputClass} placeholder={t("selectOne")} />
                  <Combobox.Portal>
                    <Combobox.Positioner sideOffset={3} className="z-[100]">
                      <Combobox.Popup className="sme-choice-list !static !block">
                        <Combobox.List>
                          {(v: Company) => (
                            <Combobox.Item
                              key={v.profileId}
                              value={v}
                              className="cursor-pointer px-3 py-2 data-highlighted:bg-slate-100"
                            >
                              <strong>{v.name}</strong>
                              <small>{v.bin}</small>
                            </Combobox.Item>
                          )}
                        </Combobox.List>
                      </Combobox.Popup>
                    </Combobox.Positioner>
                  </Combobox.Portal>
                </Combobox.Root>
              </div>
            </Field>
          ) : (
            <Field label={t("bin")} id="sme-bin">
              <input
                id="sme-bin"
                className={inputClass}
                inputMode="numeric"
                maxLength={12}
                value={bin}
                onChange={(e) => setBin(e.target.value)}
              />
            </Field>
          )}
          {!request && q.isError ? <Feedback retry={() => void q.refetch()} /> : null}
          {!request && (match || (chosen && mode === "profile") || unmatched) ? (
            <div className="sme-info">
              {unmatched ? (
                t("outside")
              ) : (
                <>
                  <strong>{(match || chosen)?.name}</strong>
                  <small>{(match || chosen)?.bin}</small>
                </>
              )}
            </div>
          ) : null}
          {unmatched ? (
            <Field label={t("companyName")} id="sme-name">
              <input
                id="sme-name"
                className={inputClass}
                value={name}
                maxLength={512}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          ) : null}
          <Field label={t("basis")} id="sme-basis">
            <textarea
              id="sme-basis"
              className="profile-textarea"
              rows={3}
              maxLength={2000}
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
            />
          </Field>
          {request ? (
            <Field label={t("replyLabel")} id="sme-dd-reply">
              <textarea
                className="profile-textarea"
                id="sme-dd-reply"
                rows={3}
                maxLength={20000}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
              />
            </Field>
          ) : null}
        </fieldset>
        {invalid || write.error ? (
          <p className="sme-error" role="alert">
            {write.error ? p(write.error) : mode === "bin" && !eligibleBin ? t("binError") : t("required")}
          </p>
        ) : null}
      </form>
    </Panel>
  );
}
