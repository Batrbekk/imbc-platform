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
import { FileName, FileThumbnail } from "@/portal/ui/file-viewer";
import { ViewerError } from "@/portal/ui/page-viewer";
import { ProfileAttachments } from "./attachments";
import { ProductionPhotoPicker } from "./production-photo-picker";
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
    view = useTranslations("profileView"),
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
  // PP:442 `gallery()`: карточка «Фотографии производства» — «Фото: N из 10» под заголовком, «Добавить фото» в шапке,
  // ниже три категории. Решение владельца 06.12.2026: хотя бы одна фотография обязательна (MAN-41, SYS-06) — `*`.
  return (
    <>
        <ProfileAttachments
          card
          required
          description={view("galleryCount", {
            count: format.number(value.photoIds.length),
            limit: format.number(PRODUCTION_GALLERY_LIMIT),
          })}
          target={{ kind: "production", purpose: "production_photo" }}
          path="photoIds"
          label={t("gallery")}
          uploadLabel={t("addPhoto")}
          ids={value.photoIds}
          files={files}
          disabled={disabled}
          errors={errors}
          maxFiles={PRODUCTION_GALLERY_LIMIT}
          nameInFile
          onChange={(photoIds) =>
            update((current) => ({
              ...current,
              photoIds,
              photoDetails: current.photoDetails?.filter((item) => photoIds.includes(item.fileId)),
            }))
          }
          renderPicker={(picker) => (
            <ProductionPhotoPicker {...picker} onAdded={(file, detail) => update((current) => ({
              ...current,
              photoIds: [...current.photoIds, file.fileId],
              photoDetails: [...(current.photoDetails ?? []), { fileId: file.fileId, ...detail }],
            }))} />
          )}
          renderRows={(rows) =>
            productionPhotoCategories.map((category) => {
              const matching = rows.filter(({ id }) => entry(id).category === category);
              return (
                <section key={category} className="mfr-gallery-category">
                  <h4>{view(categoryLabel[category])}</h4>
                  {matching.length ? (
                    <ul className="profile-gallery-grid">{matching.map(({ item }) => item)}</ul>
                  ) : (
                    <p className="section-subtitle">{view("emptyGallery")}</p>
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
            const viewable = canDownloadFile(file) && isImage(file);
            // A-30: миниатюра — точка предпросмотра без записи «скачано» (R17); оригинал читается по щелчку в окне.
            // Имя файла — один раз, в подписи плитки, с целым расширением.
            return (
              <>
                <button
                  type="button"
                  className="profile-gallery-preview w-full"
                  aria-label={t("openPhoto", { name: title })}
                  disabled={!viewable}
                  onClick={() => {
                    if (file) setPreview({ file, saved: files.some((stored) => stored.fileId === id) });
                  }}
                >
                  {viewable && file ? (
                    <FileThumbnail
                      fileId={file.fileId}
                      version={file.versionNumber}
                      mediaType={file.mediaType ?? "image/png"}
                      byteSize={file.byteSize}
                    />
                  ) : (
                    <span className="profile-gallery-art" data-gallery-placeholder="">
                      <Icon name="file-image" />
                    </span>
                  )}
                  <span className="profile-gallery-caption">
                    <FileName name={file?.originalName ?? t("photos")} />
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
                      choices={productionPhotoCategories.map((category) => ({ value: category, label: view(categoryLabel[category]) }))}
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
          <GalleryImage
            key={preview.fileId + ":" + preview.versionNumber}
            alt={entry(preview.fileId).caption || preview.originalName || t("photos")}
            src={`/api/v1/files/${preview.fileId}/content?version=${preview.versionNumber}`}
          />
        </Panel>
      )}
    </>
  );
}

/** Подписи категорий прототипа (`option.outside|plan|inside`, PP:450). */
const categoryLabel = { outside: "photoOutside", plan: "photoPlan", inside: "photoInside" } as const;

/** Снимок в окне просмотра (SYS-04): загрузка, ошибка с «Повторить» — тот же адрес версии заново. */
function GalleryImage({ src, alt }: { src: string; alt: string }) {
  const viewer = useTranslations("portal.viewer");
  const [state, setState] = useState<"loading" | "ready" | "error">("loading"),
    [attempt, setAttempt] = useState(0);
  return (
    <div className="profile-gallery-view">
      {state === "loading" ? (
        <p className="viewer-status" role="status">
          {viewer("loading")}
        </p>
      ) : null}
      {state === "error" ? (
        <ViewerError
          error={null}
          onRetry={() => {
            setState("loading");
            setAttempt((n) => n + 1);
          }}
        />
      ) : (
        <img
          key={attempt}
          className="profile-gallery-art"
          alt={alt}
          src={src}
          onLoad={(event) => setState(event.currentTarget.naturalWidth > 0 ? "ready" : "error")}
          onError={() => setState("error")}
        />
      )}
    </div>
  );
}
