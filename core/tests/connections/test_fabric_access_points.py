"""Validation des déclarations Fabric, sans connexion réseau."""

import pytest
from pydantic import ValidationError

from skifer_atlas.connectors.access_points import AccessPoint

GUID = "f318a1aa-88d3-4f25-94f1-95fd8bc13e0c"


def point(**changes):
    fields = {"id": "fabric-test", "platform": "fabric", "host": "x.datawarehouse.fabric.microsoft.com",
              "owner": "test", "database": "lakehouse", "tenant_id": GUID,
              "oauth_client_id": GUID, "schema": "finance"}
    fields.update(changes)
    return AccessPoint.model_validate(fields)


@pytest.mark.parametrize("host", ["x.datawarehouse.fabric.microsoft.com", "localhost",
                                  "http://127.0.0.1:1433", "http://[::1]:1433"])
def test_fabric_hosts(host):
    assert point(host=host).host == host


@pytest.mark.parametrize("changes", [
    {"host": "evil.example"}, {"host": "http://localhost:bad"}, {"host": "http://x.datawarehouse.fabric.microsoft.com"},
    {"database": None}, {"tenant_id": "no"}, {"oauth_client_id": "no"},
    {"project": "project-123"}, {"warehouse_id": "123"}, {"role": "test"},
])
def test_fabric_refuse_champs_invalides(changes):
    with pytest.raises(ValidationError):
        point(**changes)


@pytest.mark.parametrize("platform", ["databricks", "snowflake", "bigquery"])
def test_autres_plateformes_refusent_champs_fabric(platform):
    fields = {"id": "autre-test", "platform": platform, "host": "https://localhost",
              "owner": "test", "database": "lakehouse"}
    if platform == "databricks":
        fields["warehouse_id"] = "123"
    if platform == "snowflake":
        fields["account"] = "test"
    with pytest.raises(ValidationError):
        AccessPoint.model_validate(fields)
