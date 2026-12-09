#!/usr/bin/env python3
import os

import aws_cdk as cdk

from infra.infra_stack import ThreeTierStack


app = cdk.App()
ThreeTierStack(app, "ThreeTierStack")

app.synth()
