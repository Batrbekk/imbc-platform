// «Производство» (`profileProduction`): показатели, оборудование и галерея (OPR-09).
import type { Locale } from "@imbc/contracts";
import { useLocale, useTranslations } from "use-intl";

import { useFormat } from "@/i18n/format";

import { Kv, KvNote, ProfileCard } from "./profile-card";
import { ClarifySection } from "./profile-header";
import { galleryImages, joinParts, lineName, type ProfileView, refLabel } from "./profile-data";
import { ProfileGallery } from "./profile-gallery";

export function ProfileProduction({ view, profileId }: { view: ProfileView; profileId: string }) {
  const t = useTranslations("portal.company");
  const production = useTranslations("profileProduction");
  const locale = useLocale() as Locale;
  const format = useFormat();
  const verified = view.verified;
  const data = verified?.production ?? null;
  const productName = (id: string) => {
    const line = verified?.products.lines.find((item) => item.identityId === id);
    return line ? lineName(line, locale) : null;
  };
  const images = galleryImages(verified, production("photos"));
  return (
    <ProfileCard title={t("card.production")} action={<ClarifySection profileId={profileId} section="production" />}>
      <div className="profile-production-grid">
        {data ? (
          <div>
            <Kv label={production("areaSqm")}>{data.areaSqm === null ? null : format.decimal(data.areaSqm)}</Kv>
            <Kv label={production("workshopCount")}>{data.workshopCount === null ? null : format.number(data.workshopCount)}</Kv>
            <Kv label={production("utilisationPercent")}>
              {data.utilisationPercent === null ? null : format.decimal(data.utilisationPercent)}
            </Kv>
            <Kv label={production("processes")}>{joinParts(data.processes.map((item) => refLabel(item, locale)))}</Kv>
            <Kv label={t("kv.equipment")}>
              {data.equipment.length
                ? data.equipment.map((item, index) => {
                    const products = joinParts(item.productIdentityIds.map(productName), ", ");
                    return (
                      <span key={index} className="block">
                        {joinParts([item.name, refLabel(item.type, locale), item.quantity === null ? null : format.number(item.quantity)])}
                        {products ? <KvNote>{production("products")}: {products}</KvNote> : null}
                      </span>
                    );
                  })
                : null}
            </Kv>
          </div>
        ) : null}
        <ProfileGallery images={images} companyName={view.name} />
      </div>
    </ProfileCard>
  );
}
