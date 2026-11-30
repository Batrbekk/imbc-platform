import {
  PRODUCTION_GALLERY_LIMIT,
  productionPhotoCategories,
  type ProductionRead,
  type ProductionWrite,
  type ProductionPhotoDetail,
  type ProfileFile,
} from "@imbc/contracts";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/format";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";
import { ProfileAttachments } from "./attachments";
import { canDownloadFile } from "./file-capabilities";
import { ProfileTextField, ProfileChoiceField } from "./form-fields";
import type { SectionFieldErrors } from "./section-draft";

export function ProductionGallery({
  value,
  files,
  disabled,
  errors,
  update,
}: {
  value: ProductionWrite;
  files: ProductionRead["photos"];
  disabled: boolean;
  errors: SectionFieldErrors;
  update: (apply: (current: ProductionWrite) => ProductionWrite) => void;
}) {
  const t = useTranslations("profileProduction"),
    ui = useTranslations("portal.ui");
  const format = useFormat();
  const [selected, setPreview] = useState<{ file: ProfileFile; saved: boolean } | null>(null);
  const details = new Map(value.photoDetails?.map((row) => [row.fileId, row]));
  const entry = (fileId: string): ProductionPhotoDetail =>
    details.get(fileId) ?? { fileId, category: "inside", caption: null };
  const preview =
    selected && value.photoIds.includes(selected.file.fileId)
      ? (files.find((file) => file.fileId === selected.file.fileId) ?? (!selected.saved ? selected.file : null))
      : null;
  const isImage = (file: ProfileFile | undefined) =>
    !!file && ["image/png", "image/jpeg"].includes(file.mediaType ?? "");
  function patch(fileId: string, changes: Partial<Pick<ProductionPhotoDetail, "category" | "caption">>) {
    update((current) => {
      const byId = new Map(current.photoDetails?.map((row) => [row.fileId, row]));
      return {
        ...current,
        photoDetails: current.photoIds.map((id) => ({
          ...(byId.get(id) ?? { fileId: id, category: "inside" as const, caption: null }),
          ...(id === fileId ? changes : {}),
        })),
      };
    });
  }
  return (
    <section className="profile-card mfr-card">
      <header className="profile-card-header">
        <h3>{t("gallery")}</h3>
        <small>
          {t("galleryCount", {
            count: format.number(value.photoIds.length),
            limit: format.number(PRODUCTION_GALLERY_LIMIT),
          })}
        </small>
      </header>
      <div className="profile-card-body">
        <ProfileAttachments
          target={{ kind: "production", purpose: "production_photo" }}
          path="photoIds"
          label={t("photos")}
          uploadLabel={t("addPhoto")}
          ids={value.photoIds}
          files={files}
          disabled={disabled}
          errors={errors}
          maxFiles={PRODUCTION_GALLERY_LIMIT}
          onChange={(photoIds) =>
            update((current) => ({
              ...current,
              photoIds,
              photoDetails: current.photoDetails?.filter((item) => photoIds.includes(item.fileId)),
            }))
          }
          renderRows={(rows) =>
            productionPhotoCategories.map((category) => {
              const matching = rows.filter(({ id }) => entry(id).category === category);
              return (
                <section key={category} className="mfr-gallery-category">
                  <h4>{t(category)}</h4>
                  {matching.length ? (
                    <ul className="profile-gallery-grid">{matching.map(({ item }) => item)}</ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">{t("emptyCategory")}</p>
                  )}
                </section>
              );
            })
          }
          renderFile={(id, file) => {
            const row = entry(id),
              index = value.photoIds.indexOf(id),
              path = `photoDetails.${index}`;
            const title = row.caption || file?.originalName || t("photos");
            // File reads are metered: only request the captured version after an explicit click.
            return (
              <>
                <button
                  type="button"
                  className="profile-gallery-preview w-full"
                  aria-label={t("openPhoto", { name: title })}
                  disabled={!canDownloadFile(file) || !isImage(file)}
                  onClick={() => {
                    if (file) setPreview({ file, saved: files.some((stored) => stored.fileId === id) });
                  }}
                >
                  <span className="profile-gallery-art" data-gallery-placeholder="">
                    <Icon name="image" />
                  </span>
                  <span className="profile-gallery-caption">
                    {title}
                    <Icon name="arrows-out" />
                  </span>
                </button>
                {!disabled && (
                  <div className="space-y-2">
                    <ProfileTextField
                      label={t("caption")}
                      path={path + ".caption"}
                      value={row.caption}
                      disabled={false}
                      errors={errors}
                      onChange={(caption) => patch(id, { caption })}
                    />
                    <ProfileChoiceField
                      label={t("category")}
                      path={path + ".category"}
                      value={row.category}
                      disabled={false}
                      errors={errors}
                      choices={productionPhotoCategories.map((category) => ({ value: category, label: t(category) }))}
                      onChange={(category) => {
                        if (productionPhotoCategories.some((key) => key === category))
                          patch(id, { category: category as ProductionPhotoDetail["category"] });
                      }}
                    />
                  </div>
                )}
              </>
            );
          }}
        />
      </div>
      {preview && canDownloadFile(preview) && isImage(preview) && (
        <Panel
          open
          title={entry(preview.fileId).caption || preview.originalName || t("photos")}
          icon="image"
          onClose={() => setPreview(null)}
          footer={
            <Button type="button" variant="outline" data-fa="panel-close">
              {ui("close")}
            </Button>
          }
        >
          <div className="profile-gallery-view">
            <img
              className="profile-gallery-art"
              alt={entry(preview.fileId).caption || preview.originalName || t("photos")}
              src={`/api/v1/files/${preview.fileId}/content?version=${preview.versionNumber}`}
            />
          </div>
        </Panel>
      )}
    </section>
  );
}
