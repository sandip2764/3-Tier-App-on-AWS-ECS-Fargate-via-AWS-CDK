import aws_cdk as core
import aws_cdk.assertions as assertions
from aws_cdk.assertions import Match

from infra.infra_stack import ThreeTierStack


def _synth_template() -> assertions.Template:
    app = core.App()
    stack = ThreeTierStack(app, "ThreeTierStack")
    return assertions.Template.from_stack(stack)


def test_vpc_has_two_azs_and_single_nat_gateway():
    template = _synth_template()
    template.resource_count_is("AWS::EC2::VPC", 1)
    template.resource_count_is("AWS::EC2::NatGateway", 1)
    template.resource_count_is("AWS::EC2::Subnet", 6)


def test_rds_postgres_in_isolated_subnets_with_secret():
    template = _synth_template()
    template.has_resource_properties(
        "AWS::RDS::DBInstance",
        {
            "DBInstanceClass": "db.t4g.micro",
            "Engine": "postgres",
            "PubliclyAccessible": False,
            "MultiAZ": False,
            "StorageEncrypted": True,
            "DBName": "appdb",
        },
    )
    template.resource_count_is("AWS::SecretsManager::Secret", 1)


def test_ecs_cluster_services_and_backend_secrets():
    template = _synth_template()
    template.resource_count_is("AWS::ECS::Cluster", 1)
    template.resource_count_is("AWS::ECS::Service", 2)

    template.has_resource_properties(
        "AWS::ECS::TaskDefinition",
        {
            "ContainerDefinitions": Match.array_with(
                [
                    Match.object_like(
                        {
                            "Name": "BackendContainer",
                            "PortMappings": [
                                {"ContainerPort": 3000, "Protocol": "tcp"}
                            ],
                            "Secrets": Match.array_with(
                                [
                                    Match.object_like({"Name": "DB_USER"}),
                                    Match.object_like({"Name": "DB_PASSWORD"}),
                                ]
                            ),
                        }
                    )
                ]
            )
        },
    )


def test_alb_routes_api_to_backend_and_default_to_frontend():
    template = _synth_template()
    template.has_resource_properties(
        "AWS::ElasticLoadBalancingV2::LoadBalancer",
        {"Scheme": "internet-facing", "Type": "application"},
    )
    template.has_resource_properties(
        "AWS::ElasticLoadBalancingV2::ListenerRule",
        {
            "Priority": 10,
            "Conditions": [
                {
                    "Field": "path-pattern",
                    "PathPatternConfig": {"Values": ["/api/*"]},
                }
            ],
        },
    )
    template.has_resource_properties(
        "AWS::ElasticLoadBalancingV2::TargetGroup",
        {"HealthCheckPath": "/health", "Port": 3000},
    )
    template.has_resource_properties(
        "AWS::ElasticLoadBalancingV2::TargetGroup",
        {"HealthCheckPath": "/", "Port": 80},
    )


def test_security_group_isolation():
    template = _synth_template()

    # ALB allows port 80 from 0.0.0.0/0
    template.has_resource_properties(
        "AWS::EC2::SecurityGroup",
        {
            "GroupDescription": "Public application load balancer",
            "SecurityGroupIngress": [
                {
                    "CidrIp": "0.0.0.0/0",
                    "FromPort": 80,
                    "IpProtocol": "tcp",
                    "ToPort": 80,
                }
            ],
        },
    )

    # Frontend and backend allow traffic from ALB SG; DB allows 5432 from backend SG
    template.has_resource_properties(
        "AWS::EC2::SecurityGroupIngress",
        {"FromPort": 80, "ToPort": 80, "IpProtocol": "tcp"},
    )
    template.has_resource_properties(
        "AWS::EC2::SecurityGroupIngress",
        {"FromPort": 3000, "ToPort": 3000, "IpProtocol": "tcp"},
    )
    template.has_resource_properties(
        "AWS::EC2::SecurityGroupIngress",
        {"FromPort": 5432, "ToPort": 5432, "IpProtocol": "tcp"},
    )
