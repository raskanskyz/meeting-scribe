Published AWS Signature Version 4 test suite (request, canonical request,
string to sign and Authorization header per case), copied unchanged from
https://github.com/boto/botocore/tree/develop/tests/unit/auth/aws4_testsuite
under the Apache License 2.0 (LICENSE and NOTICE alongside).
Credentials: AKIDEXAMPLE / wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY,
region us-east-1, service "service", time 2015-08-30T12:36:00Z.
Only the cases that apply to an S3 client are kept: the suite's path
normalisation cases are left out because S3 signs the path as sent.
