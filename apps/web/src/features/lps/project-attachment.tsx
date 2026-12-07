import type { LpsProjectAttachment } from "@imbc/contracts";
import { Icon } from "@/portal/ui/icon";
import { fileVersionUrl } from "@/portal/ui/file-viewer";

export function ProjectAttachmentLink({ value }: { value: LpsProjectAttachment }) {
  return (
    <a
      className="inline-flex max-w-full items-center gap-2 text-sm underline"
      href={fileVersionUrl(value.fileObjectId, value.versionNumber)}
      download={value.name}
    >
      <Icon name="download-simple" />
      <span className="break-words" translate="no">
        {value.name}
      </span>
    </a>
  );
}
