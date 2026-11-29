"""Offline guards for the activation-time staging-only Admin API upgrade."""
import fcntl
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().with_name("staging-admin-api-scope.py")
spec = importlib.util.spec_from_file_location("staging_admin_scope", SOURCE)
assert spec and spec.loader
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


class ActivationGuards(unittest.TestCase):
    def test_must_inherit_lock_from_the_release_open_file_description(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            with (base / "run.lock").open("wb") as owner, (base / "run.lock").open("rb") as other:
                with patch.object(tool, "BASE", base), patch.object(tool, "private_file"):
                    with self.assertRaisesRegex(tool.Refused, "not held"):
                        tool.inherit_activation_lock(owner.fileno())
                    fcntl.flock(owner.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    with self.assertRaisesRegex(tool.Refused, "not inherited"):
                        tool.inherit_activation_lock(other.fileno())
                    tool.inherit_activation_lock(owner.fileno())
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(other.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_exact_running_image_identity_and_release_are_required(self):
        sha = "f" * 40
        src = Path("/var/lib/imbc-staging-e8f1692/releases") / sha / "src"
        cid = "a" * 64
        image = "sha256:" + "b" * 64
        row = {
            "Id": cid, "Name": "/" + tool.PROJECT + "-keycloak-1", "Image": image,
            "State": {"Running": True, "Restarting": False},
            "Config": {"Image": "imbc/keycloak:portal-" + sha, "Labels": {
                "com.docker.compose.project": tool.PROJECT, "com.docker.compose.service": "keycloak",
                "com.docker.compose.project.working_dir": str(src),
            }},
        }

        class Inspector:
            tag_image = image

            def inspect(self, kind, _):
                return row if kind == "container" else {"Id": self.tag_image}

        guard = Inspector()
        self.assertIs(tool.owned_image(guard, cid, "keycloak", src, sha), row)
        guard.tag_image = "sha256:" + "c" * 64
        with self.assertRaisesRegex(tool.Refused, "container or image"):
            tool.owned_image(guard, cid, "keycloak", src, sha)
        guard.tag_image = image
        row["Config"]["Labels"]["com.docker.compose.project"] = "imbc"
        with self.assertRaises(tool.Refused):
            tool.owned_image(guard, cid, "keycloak", src, sha)


class Credentials(unittest.TestCase):
    def test_only_fixed_missing_scope_guidance_reaches_deployment_receipt(self):
        sync = tool.load(SOURCE.parents[2] / "infrastructure/azure/sync-realm.py", "test_scope_sync")
        problem = sync.MissingAdminApiScope()
        problem.args = ("untrusted-detail",)
        with patch.object(sync, "reconcile_admin_api_scope", side_effect=problem):
            with self.assertRaises(tool.Refused) as result:
                tool.assign_scope(sync, None, None)
        self.assertIn("kc-admin-api is missing", str(result.exception))
        self.assertNotIn("untrusted-detail", str(result.exception))

    def test_probe_requires_success_and_never_puts_credentials_in_argv(self):
        username, password, bearer = "fixture-user-private", "fixture-pass-private", "private.token.value"
        env = {"KC_HTTP_RELATIVE_PATH": "/kc", "KC_DB_URL": "jdbc:postgresql://postgres:5432/keycloak",
               "KC_HOSTNAME": "http://127.0.0.1:18080/kc", "KEYCLOAK_SMTP_HOST": "mailpit",
               "KC_BOOTSTRAP_ADMIN_USERNAME": username, "KC_BOOTSTRAP_ADMIN_PASSWORD": password}
        keycloak = {"Config": {"Env": [k + "=" + v for k, v in env.items()]}}
        probe_success = True
        operations = []

        def run(command, data):
            self.assertTrue(all(all(secret not in value for secret in (username, password, bearer)) for value in command))
            self.assertEqual(command[:6], [tool.DOCKER, "--host", "unix:///run/docker.sock", "exec", "-i", "owned-api"])
            request = json.loads(data)
            operations.append(request["op"])
            if request["op"] == "auth":
                self.assertEqual((request["username"], request["password"]), (username, password))
                return json.dumps({"bearer": bearer})
            if request["op"] == "read":
                self.assertEqual(request, {"op": "read", "path": "client-scopes", "bearer": bearer})
                return "[]"
            self.assertEqual(request, {"op": "probe"})
            return json.dumps({"read": probe_success})

        class AlreadyConfigured:
            @staticmethod
            def reconcile_admin_api_scope(get, _put):
                get("client-scopes", "fixture")
                return False

        with patch.object(tool, "run", side_effect=run):
            self.assertFalse(tool.reconcile(AlreadyConfigured, "owned-api", keycloak))
            self.assertEqual(operations, ["auth", "read", "probe"])
            probe_success = False
            with self.assertRaisesRegex(tool.Refused, "read was not verified"):
                tool.reconcile(AlreadyConfigured, "owned-api", keycloak)


if __name__ == "__main__":
    unittest.main()
