import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { sectionKind } from './enums.js';
import { catalogVisible } from './platform.js';
import { profileSection, sectionRevision } from './profile.js';

export const catalogProjectionSection = pgTable(
  'catalog_projection_section',
  {
    profileId: uuid('profile_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    kind: sectionKind('kind').notNull(),
    profileSectionId: uuid('profile_section_id').notNull(),
    sectionRevisionId: uuid('section_revision_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_projection_section_pkey', columns: [t.profileId, t.kind] }),
    foreignKey({ name: 'catalog_map_profile_fk', columns: [t.profileId, t.organizationId],
      foreignColumns: [catalogVisible.profileId, catalogVisible.organizationId] }).onDelete('cascade'),
    foreignKey({ name: 'catalog_map_section_fk', columns: [t.profileSectionId, t.profileId, t.organizationId, t.kind],
      foreignColumns: [profileSection.id, profileSection.profileId, profileSection.organizationId, profileSection.kind] }),
    foreignKey({ name: 'catalog_map_revision_fk', columns: [t.sectionRevisionId, t.profileSectionId, t.organizationId],
      foreignColumns: [sectionRevision.id, sectionRevision.profileSectionId, sectionRevision.organizationId] }),
  ],
);

export const catalogProfileFacet = pgTable(
  'catalog_profile_facet',
  {
    profileId: uuid('profile_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    facet: text('facet').notNull(),
    code: text('code').notNull(),
  },
  (t) => [
    primaryKey({ name: 'catalog_profile_facet_pkey', columns: [t.profileId, t.facet, t.code] }),
    foreignKey({ name: 'catalog_facet_profile_fk', columns: [t.profileId, t.organizationId],
      foreignColumns: [catalogVisible.profileId, catalogVisible.organizationId] }).onDelete('cascade'),
    check('catalog_profile_facet_facet_check', sql`${t.facet} = 'region'`),
    check('catalog_profile_facet_code_check', sql`${t.code} <> ''`),
    index('catalog_facet_lookup_idx').on(t.facet, t.code, t.profileId),
  ],
);
