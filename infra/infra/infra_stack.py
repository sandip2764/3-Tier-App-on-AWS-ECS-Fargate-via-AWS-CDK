from pathlib import Path

from aws_cdk import (
    CfnOutput,
    CfnParameter,
    RemovalPolicy,
    Stack,
    aws_ec2 as ec2,
    aws_ecr as ecr,
    aws_ecs as ecs,
    aws_elasticloadbalancingv2 as elbv2,
    aws_logs as logs,
    aws_rds as rds,
)
from constructs import Construct

REPO_ROOT = Path(__file__).resolve().parents[2]
class ThreeTierStack(Stack):

    def __init__(self, scope: Construct, construct_id: str, **kwargs) -> None:
        super().__init__(scope, construct_id, **kwargs)

        vpc = ec2.Vpc(
            self,
            "AppVpc",
            max_azs=2,
            nat_gateways=1,
            subnet_configuration=[
                ec2.SubnetConfiguration(
                    name="Public",
                    subnet_type=ec2.SubnetType.PUBLIC,
                    cidr_mask=24,
                ),
                ec2.SubnetConfiguration(
                    name="Application",
                    subnet_type=ec2.SubnetType.PRIVATE_WITH_EGRESS,
                    cidr_mask=24,
                ),
                ec2.SubnetConfiguration(
                    name="Database",
                    subnet_type=ec2.SubnetType.PRIVATE_ISOLATED,
                    cidr_mask=24,
                ),
            ],
        )

        alb_sg = ec2.SecurityGroup(
            self, "AlbSG", vpc=vpc, description="Public application load balancer"
        )
        frontend_sg = ec2.SecurityGroup(
            self, "FrontendSG", vpc=vpc, description="Frontend Fargate tasks"
        )
        backend_sg = ec2.SecurityGroup(
            self, "BackendSG", vpc=vpc, description="Backend Fargate tasks"
        )
        db_sg = ec2.SecurityGroup(
            self, "DatabaseSG", vpc=vpc, description="PostgreSQL database"
        )

        alb_sg.add_ingress_rule(
            ec2.Peer.any_ipv4(),
            ec2.Port.tcp(80),
            "Allow HTTP from the internet",
        )
        db_sg.add_ingress_rule(
            backend_sg,
            ec2.Port.tcp(5432),
            "Allow PostgreSQL from backend tasks",
        )

        backend_port = 3000

        backend_sg.add_ingress_rule(
            alb_sg,
            ec2.Port.tcp(backend_port),
            "Allow ALB traffic to the backend API",
        )

        database = rds.DatabaseInstance(
            self,
            "PostgresDB",
            engine=rds.DatabaseInstanceEngine.POSTGRES,
            instance_type=ec2.InstanceType("t4g.micro"),
            vpc=vpc,
            vpc_subnets=ec2.SubnetSelection(
                subnet_type=ec2.SubnetType.PRIVATE_ISOLATED,
            ),
            security_groups=[db_sg],
            publicly_accessible=False,
            multi_az=False,
            credentials=rds.Credentials.from_generated_secret("postgres"),
            database_name="appdb",
            allocated_storage=20,
            storage_encrypted=True,
        )

        cluster = ecs.Cluster(
            self,
            "AppCluster",
            vpc=vpc,
        )
        
        backend_repo_name = CfnParameter(
            self,
            "BackendRepoName",
            type="String",
            description="Name of the ECR repository containing the backend image",
        )
        backend_image_tag = CfnParameter(
            self,
            "BackendImageTag",
            type="String",
            description="Git commit SHA used as the backend image tag",
        )

        backend_repo = ecr.Repository.from_repository_name(
            self,
            "BackendRepo",
            backend_repo_name.value_as_string,
        )

        backend_log_group = logs.LogGroup(
            self,
            "BackendLogGroup",
            retention=logs.RetentionDays.ONE_WEEK,
            removal_policy=RemovalPolicy.DESTROY,
        )

        backend_task = ecs.FargateTaskDefinition(
            self,
            "BackendTask",
            cpu=256,
            memory_limit_mib=512,
        )

        backend_container = backend_task.add_container(
            "BackendContainer",
            image=ecs.ContainerImage.from_ecr_repository(
                backend_repo,
                tag=backend_image_tag.value_as_string,
            ),
            logging=ecs.LogDrivers.aws_logs(
                stream_prefix="backend",
                log_group=backend_log_group,
            ),
            port_mappings=[
                ecs.PortMapping(container_port=backend_port)
            ],

            environment={
                "DB_HOST": database.db_instance_endpoint_address,
                "DB_PORT": database.db_instance_endpoint_port,
                "DB_NAME": "appdb",
            },
            secrets={
                "DB_USER": ecs.Secret.from_secrets_manager(
                    database.secret, "username"
                ),
                "DB_PASSWORD": ecs.Secret.from_secrets_manager(
                    database.secret, "password"
                ),
            },
        )

        backend_service = ecs.FargateService(
            self,
            "BackendService",
            cluster=cluster,
            task_definition=backend_task,
            desired_count=1,
            vpc_subnets=ec2.SubnetSelection(
                subnet_type=ec2.SubnetType.PRIVATE_WITH_EGRESS,
            ),
            security_groups=[backend_sg],
            assign_public_ip=False,
        )

        frontend_port = 80

        frontend_log_group = logs.LogGroup(
            self,
            "FrontendLogGroup",
            retention=logs.RetentionDays.ONE_WEEK,
            removal_policy=RemovalPolicy.DESTROY,
        )

        frontend_task = ecs.FargateTaskDefinition(
            self,
            "FrontendTask",
            cpu=256,
            memory_limit_mib=512,
        )

        frontend_task.add_container(
            "FrontendContainer",
            image=ecs.ContainerImage.from_asset(str(REPO_ROOT / "frontend")),
            logging=ecs.LogDrivers.aws_logs(
                stream_prefix="frontend",
                log_group=frontend_log_group,
            ),
            port_mappings=[
                ecs.PortMapping(container_port=frontend_port)
            ],
        )

        frontend_service = ecs.FargateService(
            self,
            "FrontendService",
            cluster=cluster,
            task_definition=frontend_task,
            desired_count=1,
            vpc_subnets=ec2.SubnetSelection(
                subnet_type=ec2.SubnetType.PRIVATE_WITH_EGRESS,
            ),
            security_groups=[frontend_sg],
            assign_public_ip=False,
        )

        frontend_sg.add_ingress_rule(
            alb_sg,
            ec2.Port.tcp(frontend_port),
            "Allow ALB traffic to the frontend container",
        )

        alb = elbv2.ApplicationLoadBalancer(
            self,
            "AppLoadBalancer",
            vpc=vpc,
            internet_facing=True,
            vpc_subnets=ec2.SubnetSelection(
                subnet_type=ec2.SubnetType.PUBLIC,
            ),
            security_group=alb_sg,
        )

        listener = alb.add_listener(
            "HttpListener",
            port=80,
            open=False,
        )

        listener.add_targets(
            "FrontendTargets",
            port=frontend_port,
            protocol=elbv2.ApplicationProtocol.HTTP,
            targets=[frontend_service],
            health_check=elbv2.HealthCheck(path="/"),
        )

        listener.add_targets(
            "BackendTargets",
            port=backend_port,
            protocol=elbv2.ApplicationProtocol.HTTP,
            targets=[backend_service],
            priority=10,
            conditions=[
                elbv2.ListenerCondition.path_patterns(["/api/*"])
            ],
            health_check=elbv2.HealthCheck(path="/health"),
        )

        CfnOutput(
            self,
            "LoadBalancerUrl",
            value=f"http://{alb.load_balancer_dns_name}",
            description="Public HTTP URL of the Application Load Balancer",
        )