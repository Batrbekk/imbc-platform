// OP-03 uses the API's different v2 company projections. Validate these synthetic replies before launching Chrome.
import {
  SECTION_KINDS, catalogInternalCompanySchema, catalogObserverCompanySchema, catalogPublicCompanySchema,
} from '../../packages/contracts/dist/index.js';

export const editionAddresses = { published: 'QA published office address', current: 'QA working office address' };

export function companyCards(base, id) {
  const main = {
    legalInformation: {
      legalName: base.nameRu, alternativeName: base.nameEn, legalForm: null, directorFullName: null,
      stateRegisteredOn: null, legalAddress: editionAddresses.published, founders: [], oked: [],
    },
    website: null, companyPhone: null, contactEmail: null, registry: { registered: false, firstInclusionOn: null },
    regions: [], sites: [],
  };
  const workingMain = { ...main, legalInformation: { ...main.legalInformation, legalAddress: editionAddresses.current } };
  const verifiedSections = {
    main_information: main, contacts: { contacts: [] },
    personnel: {
      managersCount: null, engineersCount: null, productionWorkersCount: null, nonresidentCount: null,
      totalHeadcount: null, organisationCharts: [], cvs: [],
    },
    products: { lines: [], selectedReferences: { commodityTypes: [], tnVed: [], kpved: [], units: [] }, extract: null },
    production: { areaSqm: null, workshopCount: null, utilisationPercent: null, processes: [], photos: [], equipment: [] },
    certificates: { certificates: [] }, documents: { documents: [] },
  };
  const publicCard = {
    ...base, contractVersion: 2, view: 'public', legalName: base.nameRu, suppliedNameEn: base.nameEn,
    profileRegisteredAt: base.verifiedAt, regions: [base.region], verifiedSections,
  };
  const operator = catalogPublicCompanySchema.parse(publicCard), observer = catalogObserverCompanySchema.parse(publicCard);
  function internal(published) {
    return catalogInternalCompanySchema.parse({
      contractVersion: 2, view: 'internal', profileId: base.profileId, organizationId: id(4), bin: base.bin,
      profileStatus: published ? 'verified' : 'draft', profileRegisteredAt: base.verifiedAt,
      verifiedAt: published ? base.verifiedAt : null, published,
      selectedSections: SECTION_KINDS.map((kind, index) => {
        if (kind === 'main_information') return { kind, revisionId: id(30), basis: 'working', state: 'working', data: workingMain };
        if (published) return { kind, revisionId: id(20 + index), basis: 'verified', state: 'verified', data: verifiedSections[kind] };
        return { kind, revisionId: null, basis: 'missing', state: null, data: null };
      }),
    });
  }
  return { operator, observer, published: internal(operator), unpublished: internal(null) };
}
