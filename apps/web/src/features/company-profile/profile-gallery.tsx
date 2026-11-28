// Галерея производства (`profileGallery`) и просмотр снимка (`openGallery`): снимки с доступным файлом (OPR-09).
// Содержимое файла читается только в окне просмотра, открытом щелчком (OPR-12, R17).
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";
import { Button, GhostButton } from "@/portal/ui/button";
import { Icon } from "@/portal/ui/icon";
import { Panel } from "@/portal/ui/panel";

import { ProfileFile } from "./profile-documents";
import { useFileSize } from "./use-file-size";

import type { GalleryImage } from "./profile-data";

export function ProfileGallery({ images, companyName }: { images: GalleryImage[]; companyName: string }) {
  const t = useTranslations("portal.company");
  const ui = useTranslations("portal.ui");
  const format = useFormat();
  const size = useFileSize();
  const [index, setIndex] = useState<number | null>(null);
  if (!images.length)
    return (
      <div className="profile-gallery-empty">
        <Icon name="images" />
        <span>{t("galleryEmpty")}</span>
      </div>
    );
  const current = index === null ? null : images[((index % images.length) + images.length) % images.length];
  const at = current ? images.indexOf(current) : 0;
  return (
    <>
      <div className="profile-gallery-grid">
        {images.map((image, i) => (
          <button
            key={image.key}
            type="button"
            className="profile-gallery-preview"
            data-fa="profile-gallery"
            data-fv={i}
            aria-label={t("galleryOpen", { name: image.title })}
            onClick={() => setIndex(i)}
          >
            {/* Отступление от прототипа (OPR-12, R17): у него на плитке снимок. Здесь — значок в той же рамке: точка
                `/api/v1/files/…/content` читает оригинал целиком, пишет в аудит `file.downloaded` и допускает два
                одновременных чтения на пользователя. Снимок грузится только в окне просмотра по щелчку; миниатюра
                вернётся вместе с точкой предпросмотра без записи о скачивании. */}
            <span className="profile-gallery-art" data-gallery-placeholder="">
              <Icon name="image" />
            </span>
            <span className="profile-gallery-caption">
              <span>{image.title}</span>
              <Icon name="arrows-out" />
            </span>
          </button>
        ))}
      </div>
      {current ? (
        <Panel
          open
          title={current.title}
          icon="images"
          onClose={() => setIndex(null)}
          footer={
            <>
              {images.length > 1 ? (
                <div className="flex items-center gap-2 mr-auto">
                  <GhostButton icon="caret-left" label={t("galleryPrev")} data-fa="profile-gallery-prev" onClick={() => setIndex(at - 1)} />
                  <span className="text-xs text-slate-500 tabular-nums">
                    {format.number(at + 1)} / {format.number(images.length)}
                  </span>
                  <GhostButton icon="caret-right" label={t("galleryNext")} data-fa="profile-gallery-next" onClick={() => setIndex(at + 1)} />
                </div>
              ) : null}
              <Button label={ui("close")} data-fa="panel-close" />
            </>
          }
        >
          <div className="profile-gallery-view">
            <img src={current.src} alt={current.title} className="profile-gallery-art" />
            <p className="text-xs text-slate-500 mt-3">{companyName}</p>
            <div className="flex flex-wrap items-center gap-3 mt-3">
              <span className="text-xs text-slate-500 tabular-nums">{size(current.file)}</span>
              <ProfileFile file={current.file} name={current.title} />
            </div>
          </div>
        </Panel>
      ) : null}
    </>
  );
}
