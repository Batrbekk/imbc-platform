export type SyntheticProfileFilePurpose =
  | 'document_file' | 'organisation_chart' | 'cv' | 'unified_register_extract'
  | 'production_photo' | 'conformity_certificate';
export interface SyntheticObjectIdentity {
  profileId: string;
  organizationId: string;
  objectId: string;
  purpose: SyntheticProfileFilePurpose;
}
export interface SyntheticFileMetadata {
  storageKey: string;
  originalName: string;
  byteSize: number;
  declaredMediaType: 'application/pdf' | 'image/png';
  detectedMediaType: 'application/pdf' | 'image/png';
  checksum: string;
}
export interface SyntheticObjectRow extends SyntheticObjectIdentity, SyntheticFileMetadata {
  versionId: string;
  versionNumber: 1;
  dataClass: 'b_manufacturer';
  registered: true;
}
export interface PortableObjectProvenance {
  buildSha: string;
  planSha256: string;
  configSha256: string;
  profileCount: number;
}
export interface PortableObjectManifest extends PortableObjectProvenance {
  kind: 'imbc-nfr07-private-objects-v1';
  objects: SyntheticObjectRow[];
  purpose: 'synthetic-fixture-only';
  authorizedRelease: false;
}
export interface PortableObjectReceipt {
  manifestSHA256: string;
  profiles: number;
  objects: number;
  payloads: number;
  comparedRegistry: boolean;
  dbRestoreVerified: false;
}
export function createPortableObjectStager(): {
  stage(identity: SyntheticObjectIdentity): SyntheticFileMetadata;
  bindRegisteredRows(rows: readonly SyntheticObjectRow[], provenance: PortableObjectProvenance): PortableObjectManifest;
};
export function writePortableObjects(destination: string, value: PortableObjectManifest): PortableObjectReceipt;
export function verifyPortableObjects(path: string, pinnedManifestSHA256: string, restoredRows?: readonly SyntheticObjectRow[]): PortableObjectReceipt;
