import type { SectionKind, SectionRead } from "@imbc/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { SMALL_SCREEN_QUERY, useSmallScreen } from "@/portal/ui/use-small-screen";
import { ProfileChangesContext, ProfileEditModeContext, ProfileReturnedContext, ProfileReviewLockContext } from "./workspace-state";
import { useBeforeUnload, useBlocker } from "react-router";
import type { z } from "zod";

import { api, ApiError } from "@/lib/api";
import { isOwnProfileScopeCurrent, useOwnProfileScope } from "./scope";

export type SectionFieldErrors = Record<string, string>;
export function useSectionDraft<Read, Write>(
  kind: SectionKind,
  initial: SectionRead<Read>,
  editable: (data: Read) => Write,
  schema: z.ZodType<Write>,
  uploading = false,
  staging = false,
) {
  const cache = useQueryClient();
  const mobile = useSmallScreen(),
    reportChanges = useContext(ProfileChangesContext);
  const scope = useOwnProfileScope("sections", kind);
  const [server, setServer] = useState(initial);
  const [draft, setDraft] = useState<Write>(() => editable(initial.data));
  const returned = useContext(ProfileReturnedContext),
    reviewLocked = useContext(ProfileReviewLockContext);
  const [localEditing, setLocalEditing] = useState(initial.profileStatus !== "verified" || returned);
  // MAN-45: the published profile is edited in one workspace-wide mode («Редактировать профиль» in the
  // sidebar, as in the prototype); a returned or unpublished profile is always editable in place.
  const mode = useContext(ProfileEditModeContext);
  const shared = mode !== null && initial.profileStatus === "verified" && !returned;
  const editing = shared ? mode.editing : localEditing;
  const setEditing = (value: boolean) => (shared ? mode.setEditing(value) : setLocalEditing(value));
  const wasReturned = useRef(returned);
  useLayoutEffect(() => {
    if (returned && !wasReturned.current) setLocalEditing(true);
    wasReturned.current = returned;
  }, [returned]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [errors, setErrors] = useState<SectionFieldErrors>({});
  const dirty = JSON.stringify(draft) !== JSON.stringify(editable(server.data));
  const disabled = mobile || reviewLocked || initial.readOnly || !editing || saving || !scope.allowed;
  useLayoutEffect(() => {
    reportChanges(dirty || uploading || staging || saving);
    return () => reportChanges(false);
  }, [reportChanges, dirty, uploading, staging, saving]);
  // Sync a clean draft when a new server value arrives; dirty input keeps its original editVersion.
  if (!dirty && !uploading && !staging && !saving && initial !== server) {
    setServer(initial);
    const refreshed = editable(initial.data);
    // An availability-only refresh must keep equivalent equipment row objects and their in-flight upload controls.
    if (JSON.stringify(refreshed) !== JSON.stringify(draft)) setDraft(refreshed);
  }
  const navigationDirty=useRef(dirty);
  useLayoutEffect(()=>{navigationDirty.current=dirty},[dirty]);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => (navigationDirty.current || uploading || staging) && currentLocation.pathname !== nextLocation.pathname,
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (dirty || uploading || staging) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      [dirty, uploading, staging],
    ),
  );

  function change(value: Write) {
    if (disabled || window.matchMedia(SMALL_SCREEN_QUERY).matches) return;
    setDraft(value);
    setSaved(false);
    setErrors({});
    setFailure(null);
  }
  function reset(value: SectionRead<Read>) {
    setServer(value);
    setDraft(editable(value.data));
    setErrors({});
    setFailure(null);
  }
  async function save() {
    if (saving || uploading || staging || disabled || window.matchMedia(SMALL_SCREEN_QUERY).matches) return;
    const parsed = schema.safeParse(draft);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join("."), issue.message])));
      setFailure("validation");
      return;
    }
    setSaving(true);
    setFailure(null);
    setErrors({});
    try {
      const next = await api<SectionRead<Read>>(`/v1/profiles/own/sections/${kind}`, {
        method: "PUT",
        json: { editVersion: server.editVersion, data: parsed.data },
      });
      if (!isOwnProfileScopeCurrent(cache, scope.identity)) return;
      reset(next);
      setSaved(true);
      // «Сохранить черновик» keeps the shared edit mode on, so «Отправить изменения» stays in reach.
      if (next.profileStatus === "verified" && !shared) setEditing(false);
      cache.setQueryData(scope.queryKey, next);
      await cache.invalidateQueries({ queryKey: ["profile"], exact: false });
      navigationDirty.current=false;
      return true;
    } catch (error) {
      const problem = error instanceof ApiError ? error : null;
      setFailure(problem?.fieldErrors.some(({code}) => code === "duplicate_product")
        ? "duplicate_product" : (problem?.code ?? "internal"));
      setErrors(Object.fromEntries((problem?.fieldErrors ?? []).map(({ path, code }) => [path, code])));
    } finally {
      setSaving(false);
    }
  }
  async function reload() {
    if (saving || uploading) return;
    setSaving(true);
    try {
      const next = await api<SectionRead<Read>>(`/v1/profiles/own/sections/${kind}`);
      if (!isOwnProfileScopeCurrent(cache, scope.identity)) return;
      reset(next);
      cache.setQueryData(scope.queryKey, next);
    } catch {
      setFailure("internal");
    } finally {
      setSaving(false);
    }
  }
  function cancel() {
    reset(server);
    setSaved(false);
    if (server.profileStatus === "verified") setEditing(false);
  }
  return {
    draft,
    change,
    errors,
    setErrors,
    editing,
    setEditing,
    disabled,
    saving,
    dirty,
    saved,
    failure,
    server,
    save,
    reload,
    cancel,
    navigationGuard: {
      open: blocker.state === "blocked",
      stay: () => {
        if (blocker.state === "blocked") blocker.reset();
      },
      leave: () => {
        if (blocker.state === "blocked") blocker.proceed();
      },
    },
  };
}
