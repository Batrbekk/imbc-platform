from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import yaml

program = Path(__file__).resolve().parents[1] / 'scripts' / 'check-previews.py'
spec = importlib.util.spec_from_file_location('imbc_preview', program)
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class LocalSchemaCorpus(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.copied = self.root / 'validated'
        self.copied.mkdir()
        self.manifest = self.root / 'manifest.json'
        self.name = 'deployment-apps-v1.json'
        self.schema = self.root / self.name

    def put(self, schema=None, **overrides):
        self.schema.write_text(json.dumps({'type': 'object'} if schema is None else schema))
        digest = sha256(self.schema.read_bytes()).hexdigest()
        data = {'version': 1, 'kubernetesVersion': preview.LOCK['kubernetesVersion'], 'variant': 'standalone-strict',
                'files': {self.name: digest}} | overrides
        self.manifest.write_text(json.dumps(data))
        return sha256(self.manifest.read_bytes()).hexdigest()

    def test_copies_only_verified_bytes_and_invokes_exclusively_local_location(self):
        digest = self.put({'properties': {'value': {'$ref': '#/definitions/string'}},
                           'definitions': {'string': {'type': 'string'}}})
        preview.load_corpus(self.manifest, digest, self.copied)
        expected = (self.copied / self.name).read_bytes()
        self.schema.write_text('{}')
        self.assertNotEqual(expected, self.schema.read_bytes())
        self.assertEqual(list(self.copied.iterdir()), [self.copied / self.name])
        with patch.object(preview, 'child') as call:
            preview.strict_schema('kubeconform', 'synthetic manifest', self.copied)
        args, source = call.call_args.args
        self.assertEqual(source, 'synthetic manifest')
        self.assertIn('-strict', args)
        self.assertEqual(args.count('-schema-location'), 1)
        self.assertEqual(args[args.index('-schema-location') + 1],
                         str(self.copied / '{{.ResourceKind}}{{.KindSuffix}}.json'))
        self.assertNotIn('-ignore-missing-schemas', args)

    def test_refuses_unpinned_manifest_and_version_drift(self):
        digest = self.put(kubernetesVersion='0.0.0')
        with self.assertRaisesRegex(ValueError, 'independently approved'):
            preview.load_corpus(self.manifest, None, self.copied)
        with self.assertRaisesRegex(ValueError, 'manifest SHA-256'):
            preview.load_corpus(self.manifest, '0' * 64, self.copied)
        with self.assertRaisesRegex(ValueError, 'version mismatch'):
            preview.load_corpus(self.manifest, digest, self.copied)
        digest = self.put(variant='standalone')
        with self.assertRaisesRegex(ValueError, 'strict variant mismatch'):
            preview.load_corpus(self.manifest, digest, self.copied)

    def test_refuses_escaping_files_symlinks_and_nonlocal_schema_references(self):
        digest = self.put(files={'../escape.json': 'a' * 64})
        with self.assertRaisesRegex(ValueError, 'Invalid schema filename'):
            preview.load_corpus(self.manifest, digest, self.copied)
        digest = self.put({'$ref': 'https://schemas.invalid/example.json'})
        with self.assertRaisesRegex(ValueError, 'nonlocal reference'):
            preview.load_corpus(self.manifest, digest, self.copied)
        digest = self.put()
        same = self.root / 'other.json'
        self.schema.rename(same)
        self.schema.symlink_to(same)
        with self.assertRaises(OSError):
            preview.load_corpus(self.manifest, digest, self.copied)

    def test_refuses_file_modified_after_manifest_is_pinned(self):
        digest = self.put()
        self.schema.write_text('{"type":"string"}')
        with self.assertRaisesRegex(ValueError, 'file SHA-256'):
            preview.load_corpus(self.manifest, digest, self.copied)

    def test_qualifies_the_same_local_validator_with_a_real_field_error_contract(self):
        diagnostic = "Deployment is invalid: additionalProperties 'imbcSchemaUnknownControl' not allowed"
        negative = subprocess.CalledProcessError(1, ['kubeconform'], output=diagnostic)
        with patch.object(preview, 'child', side_effect=['', negative]) as call:
            preview.qualify_strict('kubeconform', self.copied)
        positive, invalid = [entry.args for entry in call.call_args_list]
        self.assertEqual(positive[0], invalid[0])
        actual = yaml.safe_load(invalid[1])
        self.assertEqual(actual['spec'].pop(preview.INVALID_FIELD), True)
        self.assertEqual(yaml.safe_load(positive[1]), actual)

    def test_refuses_permissive_schemas_and_unrelated_execution_errors(self):
        with patch.object(preview, 'child', side_effect=['', '']):
            with self.assertRaisesRegex(ValueError, 'accepted an unknown Deployment field'):
                preview.qualify_strict('kubeconform', self.copied)
        unavailable = subprocess.CalledProcessError(1, ['kubeconform'], stderr='local schema not found')
        with patch.object(preview, 'child', side_effect=['', unavailable]):
            with self.assertRaisesRegex(ValueError, 'did not report validation'):
                preview.qualify_strict('kubeconform', self.copied)
        with patch.object(preview, 'child', side_effect=unavailable):
            with self.assertRaises(subprocess.CalledProcessError):
                preview.qualify_strict('kubeconform', self.copied)
