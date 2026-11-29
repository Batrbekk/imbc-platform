#!/usr/bin/env python3
"""Managed settings of sync-realm.py: email and username editable only by admin (MAN-05, ADM-05),
first and last name optional (MAN-03, ADM-01: no name step after the password is set), and the Keycloak
email theme `imbc` that sends NOT-01 in the recipient's language (NOT-19, NOT-20).

    python3 infrastructure/azure/test/sync-realm.test.py
No Keycloak, Docker or network: desired realm JSON and a synthetic Docker CLI seam.
"""
from __future__ import annotations

import copy
import importlib.util
import json
import re
import unittest
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("sync_realm", ROOT / "infrastructure/azure/sync-realm.py")
sync_realm = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(sync_realm)

BOTH = ["admin", "user"]


def attribute(name: str, edit: list[str], required: bool = False) -> dict:
    result = {"name": name, "displayName": "${%s}" % name, "validations": {"length": {"max": 255}}}
    if required:
        result["required"] = {"roles": ["user"]}
    return {**result, "permissions": {"view": list(BOTH), "edit": edit}, "multivalued": False}


# Shape of Keycloak 26's default profile: every attribute editable by the user, all but username required.
DEFAULT = {
    "attributes": [attribute(name, list(BOTH), required=name != "username")
                   for name in ("username", "email", "firstName", "lastName")],
    "groups": [{"name": "user-metadata", "displayHeader": "User metadata"}],
    "unmanagedAttributePolicy": "ADMIN_EDIT",
}


def desired_profile() -> dict:
    source = json.loads((ROOT / "infrastructure/keycloak/imbc-realm.json").read_text())
    entries = source["components"]["org.keycloak.userprofile.UserProfileProvider"]
    assert len(entries) == 1 and entries[0]["providerId"] == "declarative-user-profile"
    return json.loads(entries[0]["config"]["kc.user.profile.config"][0])


def by_name(profile: dict) -> dict:
    return {a["name"]: a for a in profile["attributes"]}


def managed(profile):
    return sync_realm.managed_user_profile(profile)


class LocalKeycloakDocker(unittest.TestCase):
    container = "a" * 64

    def exercise(self, reported_project: str):
        calls = []

        def fake(command, **options):
            calls.append(command)
            self.assertEqual(command[:3], ["docker", "--host", "unix:///run/docker.sock"])
            self.assertTrue(sync_realm.DOCKER_OVERRIDES.isdisjoint(options["env"]))
            action = command[3]
            if action == "compose":
                self.assertEqual(command[4:], ["-p", "imbc", "-f", "compose.yaml", "-f", "compose.azure.yaml",
                                                "ps", "--status", "running", "--no-trunc", "-q", "keycloak"])
                return CompletedProcess(command, 0, self.container+"\n", "")
            if action == "inspect":
                self.assertEqual(command[-1], self.container)
                shape = {"id": self.container, "running": True, "restarting": False,
                         "project": reported_project, "service": "keycloak"}
                return CompletedProcess(command, 0, json.dumps(shape), "")
            self.assertEqual(action, "exec")
            self.assertEqual(command[4:6], ["-i", self.container])
            # Stop before creating an admin configuration or authenticating.
            return CompletedProcess(command, 1, "", "")

        with (patch.dict(sync_realm.os.environ, {"DOCKER_HOST": "ssh://other.local",
                                               "DOCKER_CONTEXT": "different-project-fixture", "DOCKER_TLS_VERIFY": "1"}),
              patch.object(sync_realm, "read_env",
                           return_value={"KEYCLOAK_ADMIN_USER": "fixture", "KEYCLOAK_ADMIN_PASSWORD": "fixture"}),
              patch.object(sync_realm, "desired_settings", return_value=("fixture", {}, {})),
              patch.object(sync_realm.subprocess, "run", side_effect=fake),
              self.assertRaisesRegex(sync_realm.SyncError, "Create temporary admin|Expected active IMBC")):
            sync_realm.synchronize(ROOT, "imbc")
        return [args[3] for args in calls]

    def test_nonlocal_context_cannot_redirect_compose_inspect_or_exec(self):
        self.assertEqual(self.exercise("imbc"), ["compose", "inspect", "exec"])

    def test_container_from_another_project_is_rejected_before_exec(self):
        self.assertEqual(self.exercise("different-project"), ["compose", "inspect"])


class ManagedUserProfile(unittest.TestCase):
    def test_default_profile_email_and_username_admin_only_names_optional(self) -> None:
        updated, admin_only, optional = managed(DEFAULT)
        self.assertEqual(admin_only, ["email", "username"])
        self.assertEqual(optional, ["firstName", "lastName"])
        attributes = by_name(updated)
        for name in ("email", "username"):
            self.assertEqual(attributes[name]["permissions"], {"view": BOTH, "edit": ["admin"]})
        # The email stays required; only the two names lose `required`.
        self.assertEqual(attributes["email"]["required"], {"roles": ["user"]})
        for name in ("firstName", "lastName"):
            expected = {key: value for key, value in by_name(DEFAULT)[name].items() if key != "required"}
            self.assertEqual(attributes[name], expected)
        # Everything else stays: groups, policy, validations.
        self.assertEqual(updated["groups"], DEFAULT["groups"])
        self.assertEqual(updated["unmanagedAttributePolicy"], "ADMIN_EDIT")
        self.assertEqual(attributes["email"]["validations"], by_name(DEFAULT)["email"]["validations"])
        # The input is not modified in place.
        self.assertEqual(by_name(DEFAULT)["email"]["permissions"]["edit"], BOTH)

    def test_second_run_changes_nothing(self) -> None:
        once, _, _ = managed(DEFAULT)
        twice, admin_only, optional = managed(once)
        self.assertEqual((admin_only, optional), ([], []))
        self.assertEqual(twice, once)

    def test_names_absent_are_not_an_error(self) -> None:
        profile = {"attributes": [attribute("username", BOTH), attribute("email", BOTH, required=True)]}
        updated, admin_only, optional = managed(profile)
        self.assertEqual((admin_only, optional), (["email", "username"], []))
        self.assertEqual([a["name"] for a in updated["attributes"]], ["username", "email"])

    def test_only_names_required_reports_only_names(self) -> None:
        once, _, _ = managed(DEFAULT)
        profile = copy.deepcopy(once)
        by_name(profile)["lastName"]["required"] = {"roles": ["user"]}
        _, admin_only, optional = managed(profile)
        self.assertEqual((admin_only, optional), ([], ["lastName"]))

    def test_missing_viewer_is_added_back(self) -> None:
        profile = copy.deepcopy(DEFAULT)
        by_name(profile)["email"]["permissions"] = {"view": ["admin"], "edit": ["admin"]}
        updated, admin_only, _ = managed(profile)
        self.assertEqual(admin_only, ["email", "username"])
        self.assertEqual(by_name(updated)["email"]["permissions"], {"view": BOTH, "edit": ["admin"]})

    def test_invalid_profile_is_refused_without_values(self) -> None:
        for profile in (None, {}, {"attributes": "x"}, {"attributes": [attribute("firstName", BOTH)]},
                        {"attributes": [{"name": "email", "permissions": []}, attribute("username", BOTH)]}):
            with self.assertRaises(sync_realm.SyncError):
                managed(profile)

    def test_desired_realm_profile_already_satisfies_the_sync_step(self) -> None:
        profile = desired_profile()
        unchanged, admin_only, optional = managed(profile)
        self.assertEqual((admin_only, optional), ([], []))
        self.assertEqual(unchanged, profile)
        attributes = by_name(profile)
        migration = ("imbcMigrationProvisioning", "imbcMigratedInvitation")
        self.assertEqual(list(attributes), ["username", "email", "firstName", "lastName", *migration])
        for name in ("firstName", "lastName"):
            self.assertEqual(attributes[name]["permissions"], {"view": BOTH, "edit": BOTH})
            self.assertNotIn("required", attributes[name])
        for name in migration:
            self.assertEqual(attributes[name]["permissions"], {"view": ["admin"], "edit": ["admin"]})
            self.assertFalse(attributes[name]["multivalued"])
            self.assertNotIn("required", attributes[name])
        self.assertEqual(attributes["email"]["required"], {"roles": ["user"]})
        self.assertEqual([g["name"] for g in profile["groups"]], ["user-metadata"])


def realm_source() -> dict:
    return json.loads((ROOT / "infrastructure/keycloak/imbc-realm.json").read_text())


def realm_env() -> dict[str, str]:
    """Every ${NAME} of the realm file with a dummy value, as the server .env would supply them."""
    names = set(sync_realm.PLACEHOLDER.findall((ROOT / "infrastructure/keycloak/imbc-realm.json").read_text()))
    return {name: "value" for name in names}


class AdminApiScope(unittest.TestCase):
    service_path = "clients/fixture-service"
    required_service = {
        "id": "fixture-service", "clientId": "imbc-admin-api", "protocol": "openid-connect",
        "publicClient": False, "serviceAccountsEnabled": True,
        "standardFlowEnabled": False, "directAccessGrantsEnabled": False,
    }
    scope = {"id": "scope-admin-api", "name": "kc-admin-api"}

    def fake_kcadm(self, *, service=None, available=None, refuse_assignment=False):
        default_scopes = [{"id": "preserve-me", "name": "roles"}]
        mutations = []
        cli = ["docker", "exec", "-i", "fixture-container", "kcadm.sh"]

        def run(command, *, operation, root, data=None):
            del operation
            self.assertEqual(root, ROOT)
            self.assertEqual(command[:len(cli)], cli)
            method, path, *args = command[len(cli):]
            self.assertEqual(args[:4], ["--config", "/tmp/fixture", "-r", "imbc"])
            if method == "update":
                self.assertEqual(path, self.service_path + "/default-client-scopes/" + self.scope["id"])
                self.assertEqual(args[4:], ["--no-merge", "-f", "-"])
                self.assertEqual(json.loads(data), {})
                mutations.append(path)
                if not refuse_assignment:
                    default_scopes.append(self.scope)
                return ""
            self.assertEqual(method, "get")
            if path == "clients":
                self.assertIn("clientId=imbc-admin-api", args)
                # A browser client can appear in the search response and must never be changed.
                payload = [{"id": "fixture-bff", "clientId": "imbc-bff"}, self.required_service]
            elif path == self.service_path:
                payload = self.required_service if service is None else service
            elif path == "client-scopes":
                payload = [self.scope] if available is None else available
            elif path == self.service_path + "/default-client-scopes":
                payload = default_scopes
            else:
                self.fail(f"unexpected Keycloak path: {path}")
            return json.dumps(payload)

        return cli, run, default_scopes, mutations

    def test_fresh_realm_only_requests_scope_for_the_service_account(self):
        clients = {client["clientId"]: client for client in realm_source()["clients"]}
        service = clients["imbc-admin-api"]
        self.assertIn("kc-admin-api", service["defaultClientScopes"])
        self.assertIn("roles", service["defaultClientScopes"])
        self.assertFalse(service["publicClient"])
        self.assertFalse(service["standardFlowEnabled"])
        self.assertTrue(service["serviceAccountsEnabled"])
        browser = clients["imbc-bff"]
        self.assertFalse(browser["serviceAccountsEnabled"])
        self.assertNotIn("kc-admin-api", browser.get("defaultClientScopes", []) + browser.get("optionalClientScopes", []))
        account, = (user for user in realm_source()["users"] if user.get("serviceAccountClientId") == "imbc-admin-api")
        self.assertEqual(set(account["clientRoles"]["realm-management"]),
                         {"manage-users", "view-users", "query-users", "view-events"})

    def test_existing_realm_adds_only_builtin_membership_then_skips_second_write(self):
        cli, run, default_scopes, mutations = self.fake_kcadm()
        with patch.object(sync_realm, "run", side_effect=run):
            self.assertTrue(sync_realm.ensure_admin_api_scope(cli, "/tmp/fixture", "imbc", ROOT))
            self.assertFalse(sync_realm.ensure_admin_api_scope(cli, "/tmp/fixture", "imbc", ROOT))
        self.assertEqual(len(mutations), 1)
        self.assertEqual([scope["name"] for scope in default_scopes], ["roles", "kc-admin-api"])

    def test_refuses_missing_scope_or_service_with_browser_flow(self):
        for options in ({"available": []}, {"service": {**self.required_service, "standardFlowEnabled": True}}):
            with self.subTest(options=options):
                cli, run, _, mutations = self.fake_kcadm(**options)
                with patch.object(sync_realm, "run", side_effect=run), self.assertRaises(sync_realm.SyncError):
                    sync_realm.ensure_admin_api_scope(cli, "/tmp/fixture", "imbc", ROOT)
                self.assertEqual(mutations, [])

    def test_missing_builtin_scope_identifies_supported_version_and_does_not_assign_anything(self):
        cli, run, _, mutations = self.fake_kcadm(available=[])
        with patch.object(sync_realm, "run", side_effect=run), self.assertRaisesRegex(
                sync_realm.SyncError, r"kc-admin-api.*26\.8\.2.*no changes"):
            sync_realm.ensure_admin_api_scope(cli, "/tmp/fixture", "imbc", ROOT)
        self.assertEqual(mutations, [])

    def test_requires_readback_confirmation(self):
        cli, run, _, _ = self.fake_kcadm(refuse_assignment=True)
        with patch.object(sync_realm, "run", side_effect=run), self.assertRaisesRegex(sync_realm.SyncError, "not confirmed"):
            sync_realm.ensure_admin_api_scope(cli, "/tmp/fixture", "imbc", ROOT)


class EmailTheme(unittest.TestCase):
    """emailTheme is synchronised from --email-theme (default imbc): the stock Keycloak email theme has no
    Kazakh text that is usable, so the existing realm must switch to the IMBC email theme on every rollout."""

    def desired(self, *args: str) -> dict:
        _, realm_patch, _ = sync_realm.desired_settings(realm_source(), realm_env(), "imbc", *args)
        return realm_patch

    def test_email_theme_is_a_managed_field_and_the_realm_file_takes_it_from_the_environment(self) -> None:
        self.assertIn("emailTheme", sync_realm.REALM_FIELDS)
        self.assertEqual(realm_source()["emailTheme"], "${KEYCLOAK_EMAIL_THEME}")
        self.assertEqual(realm_source()["loginTheme"], "${KEYCLOAK_LOGIN_THEME}")

    def test_email_theme_defaults_to_imbc_and_follows_the_argument(self) -> None:
        self.assertEqual(self.desired()["emailTheme"], "imbc")
        self.assertEqual(self.desired("keycloak")["emailTheme"], "keycloak")
        # Not taken from the server .env: the value is the rollout's argument, like loginTheme.
        env = {**realm_env(), "KEYCLOAK_EMAIL_THEME": "from-env"}
        _, realm_patch, _ = sync_realm.desired_settings(realm_source(), env, "imbc")
        self.assertEqual(realm_patch["emailTheme"], "imbc")
        self.assertEqual(realm_patch["loginTheme"], "imbc")

    def test_command_line_argument_default_and_override(self) -> None:
        self.assertEqual(sync_realm.parse_args([]).email_theme, "imbc")
        self.assertEqual(sync_realm.parse_args([]).theme, "imbc")
        self.assertEqual(sync_realm.parse_args(["--email-theme", "keycloak"]).email_theme, "keycloak")
        self.assertEqual(sync_realm.parse_args(["--theme", "other"]).email_theme, "imbc")

    def test_invalid_theme_names_are_refused_before_anything_is_read(self) -> None:
        for email_theme in ("", "a b", "../x", "imbc;rm", "а"):
            with self.assertRaises(sync_realm.SyncError):
                sync_realm.synchronize(ROOT / "does-not-exist", "imbc", email_theme)
        self.assertTrue(re.fullmatch(r"[A-Za-z0-9._-]+", sync_realm.parse_args([]).email_theme))

    def test_the_other_managed_realm_fields_are_unchanged(self) -> None:
        patch = self.desired()
        self.assertEqual(patch["loginTheme"], "imbc")
        self.assertEqual(patch["sslRequired"], "value")
        self.assertEqual(patch["actionTokenGeneratedByUserLifespan"], 259200)
        self.assertEqual(patch["actionTokenGeneratedByAdminLifespan"], 259200)
        self.assertNotIn("internationalizationEnabled", patch)


if __name__ == "__main__":
    unittest.main(verbosity=2)
